using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.Indexing;

public sealed record ParsedCatalog(
    Dictionary<string, List<CatalogAssetEntry>> ByBundleName,
    Dictionary<string, HashSet<string>> BundleDependenciesByName
);

/// <summary>
/// Parses Unity Addressables JSON catalogs (m_KeyDataString / m_BucketDataString / m_EntryDataString)
/// into human-readable bundle -> asset keys and bundle -> bundle dependency edges.
/// </summary>
public static class AddressablesCatalogParser
{
    public static ParsedCatalog? TryParse(ReadOnlySpan<byte> jsonBytes)
    {
        try
        {
            using var doc = JsonDocument.Parse(jsonBytes.ToArray());
            var root = doc.RootElement;
            if (!root.TryGetProperty("m_KeyDataString", out var kdEl) ||
                !root.TryGetProperty("m_BucketDataString", out var bdEl) ||
                !root.TryGetProperty("m_EntryDataString", out var edEl) ||
                !root.TryGetProperty("m_InternalIds", out var idsEl) ||
                !root.TryGetProperty("m_resourceTypes", out var rtEl))
            {
                return null;
            }

            byte[] kd = Convert.FromBase64String(kdEl.GetString() ?? "");
            byte[] bd = Convert.FromBase64String(bdEl.GetString() ?? "");
            byte[] ed = Convert.FromBase64String(edEl.GetString() ?? "");

            var internalIds = new List<string>();
            foreach (var item in idsEl.EnumerateArray())
                internalIds.Add(item.GetString() ?? "");

            var resourceTypes = new List<string>();
            foreach (var item in rtEl.EnumerateArray())
            {
                resourceTypes.Add(item.TryGetProperty("m_ClassName", out var cn) ? (cn.GetString() ?? "") : "");
            }

            // Decode buckets
            int nBuckets = BinaryPrimitives.ReadInt32LittleEndian(bd.AsSpan(0, 4));
            var buckets = new List<(string Key, int[] EntryIndices)>(nBuckets);
            int off = 4;
            for (int i = 0; i < nBuckets && off + 8 <= bd.Length; i++)
            {
                int keyOffset = BinaryPrimitives.ReadInt32LittleEndian(bd.AsSpan(off, 4));
                int cnt = BinaryPrimitives.ReadInt32LittleEndian(bd.AsSpan(off + 4, 4));
                off += 8;
                var indices = new int[cnt];
                for (int j = 0; j < cnt && off + 4 <= bd.Length; j++)
                {
                    indices[j] = BinaryPrimitives.ReadInt32LittleEndian(bd.AsSpan(off, 4));
                    off += 4;
                }
                buckets.Add((ReadKey(kd, keyOffset), indices));
            }

            // Decode entries (7 * int32 = 28 bytes each)
            int nEntries = BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(0, 4));
            var entries = new (int InternalId, int ProviderIdx, int DepKeyIdx, int DepHash, int DataIdx, int PrimaryKeyIdx, int ResTypeIdx)[nEntries];
            off = 4;
            for (int i = 0; i < nEntries && off + 28 <= ed.Length; i++)
            {
                entries[i] = (
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 4, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 8, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 12, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 16, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 20, 4)),
                    BinaryPrimitives.ReadInt32LittleEndian(ed.AsSpan(off + 24, 4))
                );
                off += 28;
            }

            var byBundle = new Dictionary<string, List<CatalogAssetEntry>>(StringComparer.OrdinalIgnoreCase);
            var bundleDeps = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);

            foreach (var e in entries)
            {
                if (e.ResTypeIdx < 0 || e.ResTypeIdx >= resourceTypes.Count) continue;
                string rt = resourceTypes[e.ResTypeIdx];
                if (rt.EndsWith("IAssetBundleResource", StringComparison.Ordinal)) continue;
                if (e.InternalId < 0 || e.InternalId >= internalIds.Count) continue;
                if (e.PrimaryKeyIdx < 0 || e.PrimaryKeyIdx >= buckets.Count) continue;

                string pk = buckets[e.PrimaryKeyIdx].Key;
                string iid = internalIds[e.InternalId];
                if (e.DepKeyIdx < 0 || e.DepKeyIdx >= buckets.Count) continue;

                var depBundleNames = new List<string>();
                foreach (int depEntryIdx in buckets[e.DepKeyIdx].EntryIndices)
                {
                    if (depEntryIdx < 0 || depEntryIdx >= entries.Length) continue;
                    int depInternalIdx = entries[depEntryIdx].InternalId;
                    if (depInternalIdx < 0 || depInternalIdx >= internalIds.Count) continue;
                    string depInternal = internalIds[depInternalIdx];
                    if (LooksLikeBundleInternalId(depInternal))
                    {
                        string bn = ExtractFileName(depInternal);
                        if (!string.IsNullOrEmpty(bn))
                            depBundleNames.Add(bn);
                    }
                }

                if (depBundleNames.Count == 0) continue;

                string primaryBundle = depBundleNames[0];
                if (!byBundle.TryGetValue(primaryBundle, out var list))
                {
                    list = [];
                    byBundle[primaryBundle] = list;
                }
                list.Add(new CatalogAssetEntry(pk, rt, iid));

                // Remaining bundles in depKey are catalog-level chained dependencies of primaryBundle!
                if (depBundleNames.Count > 1)
                {
                    if (!bundleDeps.TryGetValue(primaryBundle, out var depSet))
                    {
                        depSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        bundleDeps[primaryBundle] = depSet;
                    }
                    for (int k = 1; k < depBundleNames.Count; k++)
                    {
                        if (!depBundleNames[k].Equals(primaryBundle, StringComparison.OrdinalIgnoreCase))
                            depSet.Add(depBundleNames[k]);
                    }
                }
            }

            return new ParsedCatalog(byBundle, bundleDeps);
        }
        catch
        {
            return null;
        }
    }

    private static bool LooksLikeBundleInternalId(string s)
    {
        return s.EndsWith(".bundle", StringComparison.OrdinalIgnoreCase)
            || s.EndsWith(".ab", StringComparison.OrdinalIgnoreCase)
            || s.EndsWith(".unity3d", StringComparison.OrdinalIgnoreCase)
            || s.Contains("__data", StringComparison.OrdinalIgnoreCase);
    }

    private static string ExtractFileName(string internalId)
    {
        string normalized = internalId.Replace('\\', '/');
        int slash = normalized.LastIndexOf('/');
        return slash >= 0 ? normalized[(slash + 1)..] : normalized;
    }

    private static string ReadKey(byte[] buf, int off)
    {
        if (off < 0 || off >= buf.Length) return "";
        byte type = buf[off++];
        return type switch
        {
            0 => ReadString(buf, off, Encoding.ASCII),
            1 => ReadString(buf, off, Encoding.Unicode),
            4 when off + 4 <= buf.Length => BinaryPrimitives.ReadInt32LittleEndian(buf.AsSpan(off, 4)).ToString(),
            _ => $"<key_type_{type}>"
        };
    }

    private static string ReadString(byte[] buf, int off, Encoding enc)
    {
        if (off + 4 > buf.Length) return "";
        int len = BinaryPrimitives.ReadInt32LittleEndian(buf.AsSpan(off, 4));
        if (len < 0 || off + 4 + len > buf.Length) return "";
        return enc.GetString(buf, off + 4, len);
    }
}
