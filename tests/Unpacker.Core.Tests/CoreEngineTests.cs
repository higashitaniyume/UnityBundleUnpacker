using System.Buffers.Binary;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using UnityBundleUnpacker.Core;
using UnityBundleUnpacker.Core.Abstractions;
using UnityBundleUnpacker.Core.Audio;
using UnityBundleUnpacker.Core.Browsing;
using UnityBundleUnpacker.Core.Discovery;
using UnityBundleUnpacker.Core.Indexing;
using UnityBundleUnpacker.Core.Models;
using UnityBundleUnpacker.Core.RuntimeEnv;
using UnityBundleUnpacker.Core.Scheduling;
using UnityBundleUnpacker.Core.Settings;
using UnityBundleUnpacker.Core.Video;
using UnityBundleUnpacker.Core.Workspace;
using Xunit;

namespace UnityBundleUnpacker.Core.Tests;

public class CoreEngineTests
{
    [Fact]
    public void ServiceCollectionExtensions_RegistersAllCoreServices()
    {
        var services = new ServiceCollection();
        services.AddUnpackerCore();
        using var sp = services.BuildServiceProvider();

        Assert.NotNull(sp.GetRequiredService<ISettingsStore>());
        Assert.NotNull(sp.GetRequiredService<IBundleIndexingService>());
        Assert.NotNull(sp.GetRequiredService<IPythonEnvironmentService>());
        Assert.NotNull(sp.GetRequiredService<IWwiseAudioService>());
        Assert.NotNull(sp.GetRequiredService<IUsmVideoService>());
        Assert.NotNull(sp.GetRequiredService<IAssetBrowserService>());
        Assert.NotNull(sp.GetRequiredService<IWorkspaceService>());
        Assert.NotNull(sp.GetRequiredService<IUnpackOrchestrator>());
    }

    [Fact]
    public void JsonSettingsStore_RoundTripsAtomically()
    {
        string tmpFile = Path.Combine(Path.GetTempPath(), $"ubu_settings_{Guid.NewGuid():N}.json");
        try
        {
            var store = new JsonSettingsStore(tmpFile);
            var original = new AppSettings
            {
                Theme = "dark",
                MaxWorkers = 6,
                PipMirror = "aliyun",
                KeepStrippedBundles = true,
                LastInputPath = @"D:\Bundles",
                ExportTypes = ["Texture2D", "Audio"]
            };
            store.Save(original);

            var loaded = store.Load();
            Assert.Equal("dark", loaded.Theme);
            Assert.Equal(6, loaded.MaxWorkers);
            Assert.Equal("aliyun", loaded.PipMirror);
            Assert.True(loaded.KeepStrippedBundles);
            Assert.Equal(@"D:\Bundles", loaded.LastInputPath);
            Assert.Equal(["Texture2D", "Audio"], loaded.ExportTypes);
        }
        finally
        {
            if (File.Exists(tmpFile)) File.Delete(tmpFile);
        }
    }

    [Fact]
    public void FindUnityBundleMagic_DetectsObfuscatedPrefixOffset()
    {
        byte[] sample = Encoding.ASCII.GetBytes("KMZdF2oQabDvjehtruUnityFS\0\0\0\0\x08");
        var match = BundleScanner.FindUnityBundleMagic(sample);

        Assert.NotNull(match);
        Assert.Equal(18, match.Value.Offset);
        Assert.Equal("UnityFS", match.Value.Magic);
    }

    [Fact]
    public void FindUnityBundleMagic_DetectsZeroOffsetStandardBundle()
    {
        byte[] sample = Encoding.ASCII.GetBytes("UnityFS\0\0\0\0\x085.x.x\0");
        var match = BundleScanner.FindUnityBundleMagic(sample);

        Assert.NotNull(match);
        Assert.Equal(0, match.Value.Offset);
        Assert.Equal("UnityFS", match.Value.Magic);
    }

    [Fact]
    public void OffsetSubStream_SlicesAndSeeksAccurately()
    {
        byte[] raw = Encoding.ASCII.GetBytes("0123456789ABCDEF");
        using var ms = new MemoryStream(raw);
        using var sub = new OffsetSubStream(ms, baseOffset: 6, leaveOpen: true);

        Assert.Equal(10, sub.Length);
        byte[] buf = new byte[4];
        int read = sub.Read(buf, 0, 4);
        Assert.Equal(4, read);
        Assert.Equal("6789", Encoding.ASCII.GetString(buf));

        sub.Seek(-2, SeekOrigin.End);
        read = sub.Read(buf, 0, 4);
        Assert.Equal(2, read);
        Assert.Equal("EF", Encoding.ASCII.GetString(buf, 0, 2));
    }

    [Fact]
    public void WwiseAudioDecoder_Fnv1AndBnkParseAndHircResolve()
    {
        Assert.Equal(WwiseAudioDecoder.Fnv1Hash32("BGM_Login"), WwiseAudioDecoder.Fnv1Hash32("bgm_login"));

        uint wemId = 123456u;
        uint soundId = 1001u;
        uint actionId = 2001u;
        uint eventId = WwiseAudioDecoder.Fnv1Hash32("Play_Test_Sound");

        byte[] fakeWem = Encoding.ASCII.GetBytes("RIFF\x10\0\0\0WAVEdata\0\0\0\0");

        using var ms = new MemoryStream();
        using var bw = new BinaryWriter(ms, Encoding.ASCII, leaveOpen: true);

        bw.Write("BKHD"u8);
        bw.Write(8);
        bw.Write(145u);
        bw.Write(1u);

        bw.Write("DIDX"u8);
        bw.Write(12);
        bw.Write(wemId);
        bw.Write(0);
        bw.Write(fakeWem.Length);

        bw.Write("DATA"u8);
        bw.Write(fakeWem.Length);
        bw.Write(fakeWem);

        byte[] soundPayload = new byte[9];
        BinaryPrimitives.WriteUInt32LittleEndian(soundPayload.AsSpan(5, 4), wemId);

        byte[] actionPayload = new byte[6];
        BinaryPrimitives.WriteUInt32LittleEndian(actionPayload.AsSpan(2, 4), soundId);

        byte[] eventPayload = new byte[5];
        eventPayload[0] = 1;
        BinaryPrimitives.WriteUInt32LittleEndian(eventPayload.AsSpan(1, 4), actionId);

        int hircSize = 4 + (5 + 4 + soundPayload.Length) + (5 + 4 + actionPayload.Length) + (5 + 4 + eventPayload.Length);
        bw.Write("HIRC"u8);
        bw.Write(hircSize);
        bw.Write(3u);

        void WriteHircObj(byte type, uint id, byte[] payload)
        {
            bw.Write(type);
            bw.Write(4 + payload.Length);
            bw.Write(id);
            bw.Write(payload);
        }

        WriteHircObj(2, soundId, soundPayload);
        WriteHircObj(3, actionId, actionPayload);
        WriteHircObj(4, eventId, eventPayload);

        var parsed = WwiseAudioDecoder.ParseBnk("TEST", ms.ToArray());
        Assert.Single(parsed.Media);
        Assert.True(parsed.Media.ContainsKey(wemId));
        Assert.Equal(fakeWem, parsed.Media[wemId]);

        var resolved = WwiseAudioDecoder.ResolveEventWems(eventId, parsed.HircObjects, parsed.Media.Keys.ToHashSet());
        Assert.Single(resolved);
        Assert.Equal(wemId, resolved[0]);
    }

    [Fact]
    public void NormalizeCabName_StripsArchivePrefixAndLowercases()
    {
        Assert.Equal("cab-2c9c72c1d35866cf72ca7884fe4bdb58",
            BundleDependencyIndexer.NormalizeCabName("archive:/CAB-2c9c72c1d35866cf72ca7884fe4bdb58/CAB-2c9c72c1d35866cf72ca7884fe4bdb58"));
    }

    [Fact]
    public void BundleScanner_ScansSingleObfuscatedBundleFileDirectly()
    {
        string tmpFile = Path.Combine(Path.GetTempPath(), $"ubu_single_{Guid.NewGuid():N}.txt");
        try
        {
            byte[] header = Encoding.ASCII.GetBytes("KMZdF2oQabDvjehtruUnityFS\0\0\0\0\x085.x.x\02021.3.32f1\0padding_bytes_here");
            File.WriteAllBytes(tmpFile, header);

            var report = BundleScanner.Scan(tmpFile);

            Assert.False(report.IsZipInput);
            Assert.Single(report.Bundles);
            Assert.Equal(18, report.Bundles[0].HeaderOffset);
            Assert.Equal("UnityFS", report.Bundles[0].Magic);
            Assert.Empty(report.Warnings);
        }
        finally
        {
            if (File.Exists(tmpFile)) File.Delete(tmpFile);
        }
    }

    [Fact]
    public void JsonSettingsStore_PreservesRecentInputs()
    {
        string tmpFile = Path.Combine(Path.GetTempPath(), $"ubu_recents_{Guid.NewGuid():N}.json");
        try
        {
            var store = new JsonSettingsStore(tmpFile);
            var settings = new AppSettings
            {
                RecentInputs =
                [
                    new RecentInputEntry(@"C:\Bundles\hero.bundle", "bundle", "2026-12-20T00:00:00Z", 1, @"C:\Bundles\hero_unpacked"),
                    new RecentInputEntry(@"C:\Bundles\pack.zip", "zip", "2026-12-19T12:00:00Z", 42, @"C:\Bundles\pack_unpacked")
                ]
            };
            store.Save(settings);

            var loaded = store.Load();
            Assert.Equal(2, loaded.RecentInputs.Count);
            Assert.Equal("bundle", loaded.RecentInputs[0].Kind);
            Assert.Equal(1, loaded.RecentInputs[0].BundleCount);
            Assert.Equal(@"C:\Bundles\pack.zip", loaded.RecentInputs[1].Path);
        }
        finally
        {
            if (File.Exists(tmpFile)) File.Delete(tmpFile);
        }
    }

    [Fact]
    public void AssetBrowserService_RenameFile_RenamesSafelyAndRejectsTraversal()
    {
        string root = Path.Combine(Path.GetTempPath(), $"ubu_ren_{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(root, "Sprite"));
        try
        {
            string orig = Path.Combine(root, "Sprite", "hero_01.png");
            File.WriteAllBytes(orig, [137, 80, 78, 71]);

            var svc = new AssetBrowserService();
            var renamed = svc.RenameFile(root, "Sprite/hero_01.png", "hero_main.png");
            Assert.Equal("Sprite/hero_main.png", renamed.RelativePath);
            Assert.Equal("hero_main.png", renamed.Name);
            Assert.Equal("image", renamed.PreviewKind);
            Assert.True(File.Exists(Path.Combine(root, "Sprite", "hero_main.png")));
            Assert.False(File.Exists(orig));

            Assert.Throws<ArgumentException>(() => svc.RenameFile(root, "Sprite/hero_main.png", "../escape.png"));
            Assert.Throws<ArgumentException>(() => svc.RenameFile(root, "Sprite/hero_main.png", "sub/name.png"));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void PythonEnvironmentManager_ResolvesDefaultBundledPythonPath()
    {
        var mgr = new PythonEnvironmentManager();
        Assert.EndsWith(Path.Combine("runtime", "python", "python.exe"), mgr.BundledPythonPath);
    }

    [Fact]
    public async Task UnpackOrchestrator_ReturnsCompleteSummaryWhenCancelled()
    {
        var orchestrator = new UnpackOrchestrator(new PythonEnvironmentManager());
        using var cts = new CancellationTokenSource();
        cts.Cancel();

        var opts = new UnpackOptions
        {
            InputPath = @"C:\nonexistent_input",
            OutputDir = @"C:\nonexistent_output"
        };

        var summary = await orchestrator.RunAsync(opts, ct: cts.Token);

        Assert.True(summary.Cancelled);
        Assert.Equal(opts.InputPath, summary.InputPath);
        Assert.Equal(opts.OutputDir, summary.OutputDir);
        Assert.NotNull(summary.ExportedCounts);
        Assert.NotNull(summary.SkippedCounts);
        Assert.NotNull(summary.AllUnityObjectTypes);
        Assert.NotNull(summary.Errors);
        Assert.NotNull(summary.AudioTracks);
    }

    [Fact]
    public void BundleScanner_ReportsLiveProgressWhileScanningDirectory()
    {
        string root = Path.Combine(Path.GetTempPath(), $"ubu_scanprog_{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            byte[] header = Encoding.ASCII.GetBytes("UnityFS\0\0\0\0\x085.x.x\02022.3.62f3\0padding_data");
            File.WriteAllBytes(Path.Combine(root, "a.bundle"), header);
            File.WriteAllBytes(Path.Combine(root, "b.bnk"), Encoding.ASCII.GetBytes("BKHD\x08\0\0\0\x91\0\0\0\x01\0\0\0EXTRA"));

            var visited = new List<string>();
            var report = BundleScanner.Scan(root, onFileVisited: (rel, count, _, _) =>
            {
                Assert.True(count >= 1);
                visited.Add(rel);
            });

            Assert.Single(report.Bundles);
            Assert.Single(report.LooseAudioFiles);
            Assert.NotEmpty(visited);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void WorkspaceService_EnforcesEmptyDir_SupportsSubfolder_AndOpensByFolderOrManifest()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"ubu_ws_{Guid.NewGuid():N}");
        string emptyDir = Path.Combine(tempRoot, "empty_ws");
        string nonEmptyDir = Path.Combine(tempRoot, "occupied");
        Directory.CreateDirectory(emptyDir);
        Directory.CreateDirectory(nonEmptyDir);
        File.WriteAllText(Path.Combine(nonEmptyDir, "existing.txt"), "hello");

        try
        {
            var svc = new WorkspaceService();

            // 1. Empty directory initializes cleanly with ubu.json + output/logs/cache
            var checkEmpty = svc.InspectDirectory(emptyDir);
            Assert.True(checkEmpty.IsEmpty);
            Assert.False(checkEmpty.IsExistingWorkspace);

            var ws = svc.Create(emptyDir, "DemoProject");
            Assert.Equal("DemoProject", ws.Manifest.Name);
            Assert.True(File.Exists(Path.Combine(emptyDir, "ubu.json")));
            Assert.True(Directory.Exists(ws.OutputDir));
            Assert.True(Directory.Exists(ws.LogsDir));
            Assert.True(Directory.Exists(ws.CacheDir));

            // 2. Non-empty directory rejects direct creation, succeeds with clean subfolder
            Assert.Throws<InvalidOperationException>(() => svc.Create(nonEmptyDir, "Bad"));
            var subWs = svc.Create(nonEmptyDir, "CleanChild", subfolderName: "my_workspace");
            Assert.True(File.Exists(Path.Combine(nonEmptyDir, "my_workspace", "ubu.json")));

            // 3. Re-opening works via folder, ubu.json, AND udu.json
            var openedByFolder = svc.Open(emptyDir);
            Assert.Equal("DemoProject", openedByFolder.Manifest.Name);

            var openedByManifest = svc.Open(ws.ManifestPath);
            Assert.Equal(ws.RootDir, openedByManifest.RootDir);

            string uduCopy = Path.Combine(subWs.RootDir, "udu.json");
            File.Move(subWs.ManifestPath, uduCopy);
            var openedByUdu = svc.Open(uduCopy);
            Assert.Equal("CleanChild", openedByUdu.Manifest.Name);
            var openedFolderWithUdu = svc.Open(subWs.RootDir);
            Assert.Equal(uduCopy, openedFolderWithUdu.ManifestPath);

            // 4. Cache clearing works safely
            File.WriteAllBytes(Path.Combine(ws.CacheDir, "tmp.bin"), new byte[1024]);
            long freed = svc.ClearCache(ws.CacheDir);
            Assert.Equal(1024, freed);
            Assert.Empty(Directory.EnumerateFileSystemEntries(ws.CacheDir));
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public async Task WorkspaceService_MigratesOutputsAndArchivesSessionLogsSafely()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"ubu_mig_{Guid.NewGuid():N}");
        string srcOut = Path.Combine(tempRoot, "temp_out");
        string wsDir = Path.Combine(tempRoot, "promoted_ws");
        Directory.CreateDirectory(Path.Combine(srcOut, "Sprite"));
        Directory.CreateDirectory(wsDir);
        File.WriteAllBytes(Path.Combine(srcOut, "Sprite", "hero.png"), [137, 80, 78, 71, 1, 2, 3]);

        try
        {
            var svc = new WorkspaceService();
            var ws = svc.Create(wsDir, "Promoted");

            // Guard against copying into own descendant
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                svc.MigrateOutputDirectoryAsync(srcOut, Path.Combine(srcOut, "nested"), false));

            var res = await svc.MigrateOutputDirectoryAsync(srcOut, ws.OutputDir, deleteSourceAfterCopy: true);
            Assert.Equal(1, res.CopiedFiles);
            Assert.Equal(7, res.CopiedBytes);
            Assert.True(res.SourceDeleted);
            Assert.False(Directory.Exists(srcOut));
            Assert.True(File.Exists(Path.Combine(ws.OutputDir, "Sprite", "hero.png")));

            string? logPath = svc.WriteSessionLog(ws.LogsDir, ["[14:00:00] [INFO] [Test] line 1"], "session");
            Assert.NotNull(logPath);
            Assert.True(File.Exists(logPath));
            Assert.Contains("line 1", File.ReadAllText(logPath));
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public void BundleOutputIndexStore_MergesIncrementally_PreservesPriorOutputs_AndUpdatesRenamesAndWwise()
    {
        string outDir = Path.Combine(Path.GetTempPath(), $"ubu_prov_{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(outDir, "Sprite", "hero"));
        Directory.CreateDirectory(Path.Combine(outDir, "Audio", "WwiseSoundBanks"));
        Directory.CreateDirectory(Path.Combine(outDir, "Audio", "Decoded", "BGM_Home"));

        try
        {
            string sprite1 = Path.Combine(outDir, "Sprite", "hero", "a.png");
            string bnk1 = Path.Combine(outDir, "Audio", "WwiseSoundBanks", "BGM_Home.bnk");
            string wav1 = Path.Combine(outDir, "Audio", "Decoded", "BGM_Home", "BGM_Home_01.wav");
            File.WriteAllBytes(sprite1, [137, 80, 78, 71]);
            File.WriteAllBytes(bnk1, Encoding.ASCII.GetBytes("BKHD"));
            File.WriteAllBytes(wav1, Encoding.ASCII.GetBytes("RIFF"));

            // 1. Initial merge for two bundles
            BundleOutputIndexStore.MergeAndSave(outDir,
            [
                new BundleOutputRecord(
                    BundleId: "b1",
                    SourcePath: @"C:\Game\AssetBundles\hero.bundle",
                    RelativePath: "hero.bundle",
                    BundleName: "hero.bundle",
                    LastUnpackedUtc: "2026-12-20T07:00:00Z",
                    ExportTypesUsed: ["Sprite"],
                    ExportedCount: 1,
                    ExportedCounts: new() { ["Sprite(.png)"] = 1 },
                    ObjectTypes: new() { ["Sprite"] = 1 },
                    OutputDirs: ["Sprite/hero"],
                    OutputFiles: ["Sprite/hero/a.png"]
                ),
                new BundleOutputRecord(
                    BundleId: "b2",
                    SourcePath: @"C:\Game\AssetBundles\bgm.bundle",
                    RelativePath: "bgm.bundle",
                    BundleName: "bgm.bundle",
                    LastUnpackedUtc: "2026-12-20T07:00:00Z",
                    ExportTypesUsed: ["Audio"],
                    ExportedCount: 1,
                    ExportedCounts: new() { ["WwiseSoundBank(.bnk)"] = 1 },
                    ObjectTypes: new() { ["MonoBehaviour"] = 1 },
                    OutputDirs: ["Audio/WwiseSoundBanks"],
                    OutputFiles: ["Audio/WwiseSoundBanks/BGM_Home.bnk"]
                )
            ]);

            // 2. OutputAssetBrowser hides internal bundle_outputs.json
            var listed = OutputAssetBrowser.ListFiles(outDir);
            Assert.DoesNotContain(listed, f => f.Name.Equals(BundleOutputIndexStore.IndexFileName, StringComparison.OrdinalIgnoreCase));

            // 3. Re-running b1 with Audio-only filter (0 exports) from parent folder (different RelativePath, same SourcePath)
            //    must match by SourcePath and preserve its live Sprite output.
            BundleOutputIndexStore.MergeAndSave(outDir,
            [
                new BundleOutputRecord(
                    BundleId: "b1_parent",
                    SourcePath: @"C:\Game\AssetBundles\hero.bundle",
                    RelativePath: "AssetBundles/hero.bundle",
                    BundleName: "hero.bundle",
                    LastUnpackedUtc: "2026-12-20T07:05:00Z",
                    ExportTypesUsed: ["Audio"],
                    ExportedCount: 0,
                    ExportedCounts: new(),
                    ObjectTypes: new() { ["Sprite"] = 1 },
                    OutputDirs: [],
                    OutputFiles: []
                )
            ]);

            // 4. Attach decoded Wwise WAV track to b2
            BundleOutputIndexStore.AttachDecodedWwiseTracks(outDir,
            [
                new AudioTrackManifestEntry(
                    SourceBankOrFile: bnk1,
                    WemId: 1001,
                    EventNames: ["Play_Home"],
                    OutputRelativePath: "Audio/Decoded/BGM_Home/BGM_Home_01.wav",
                    OutputBytes: 4,
                    Success: true,
                    SampleRate: "48000",
                    Channels: "2",
                    Encoding: "Vorbis",
                    Duration: "10s",
                    Error: null
                )
            ]);

            // 5. Rename sprite on disk and update index
            string spriteRenamed = Path.Combine(outDir, "Sprite", "hero", "hero_main.png");
            File.Move(sprite1, spriteRenamed);
            BundleOutputIndexStore.UpdateRenamedFile(outDir, "Sprite/hero/a.png", "Sprite/hero/hero_main.png");

            var verified = BundleOutputIndexStore.Load(outDir, verifyExistsOnDisk: true);
            Assert.Equal(2, verified.Bundles.Count);

            var rec1 = verified.Bundles.Single(r => r.BundleName == "hero.bundle");
            Assert.Equal(1, rec1.ExportedCount);
            Assert.Contains("Sprite/hero/hero_main.png", rec1.OutputFiles);

            var rec2 = verified.Bundles.Single(r => r.BundleName == "bgm.bundle");
            Assert.Equal(2, rec2.ExportedCount);
            Assert.Contains("Audio/WwiseSoundBanks/BGM_Home.bnk", rec2.OutputFiles);
            Assert.Contains("Audio/Decoded/BGM_Home/BGM_Home_01.wav", rec2.OutputFiles);
            Assert.Contains("Audio/Decoded/BGM_Home", rec2.OutputDirs);
        }
        finally
        {
            if (Directory.Exists(outDir)) Directory.Delete(outDir, recursive: true);
        }
    }

    [Fact]
    public async Task UnpackOrchestrator_TargetedOnlyBundleIds_DoesNotDecodeUnrelatedLooseAudio()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"ubu_target_{Guid.NewGuid():N}");
        string outDir = Path.Combine(tempRoot, "out");
        Directory.CreateDirectory(tempRoot);

        try
        {
            var fakeAudio = new RecordingAudioService();
            var precomputedScan = new ScanResult(
                InputPath: Path.GetFullPath(tempRoot),
                IsZipInput: false,
                IsSlowOrNetworkDrive: false,
                DriveWarning: "",
                TotalBundles: 1,
                TotalBundleBytes: 64,
                ObfuscatedBundleCount: 0,
                DetectedPrefixes: new(),
                UnityVersions: new(),
                CatalogCount: 0,
                ChainedBundleCount: 0,
                MissingExternalCabCount: 0,
                LooseAudioCount: 1,
                ScanElapsedSeconds: 0.01,
                Bundles:
                [
                    new BundleFileEntry(
                        Id: "b_sprite",
                        SourcePath: Path.Combine(tempRoot, "sprite.bundle"),
                        RelativePath: "sprite.bundle",
                        FileName: "sprite.bundle",
                        FileSize: 64,
                        HeaderOffset: 0,
                        StrippedPrefixHex: null,
                        StrippedPrefixAscii: null,
                        Magic: "UnityFS",
                        UnityVersion: "2022.3.62f3",
                        FromZip: false,
                        ZipEntryPath: null,
                        CabNames: [],
                        ExternalCabRefs: [],
                        DirectDependencyIds: [],
                        TransitiveDependencyIds: [],
                        MissingCabRefs: [],
                        CatalogEntries: []
                    )
                ],
                LooseAudioFiles:
                [
                    new LooseAudioEntry(Path.Combine(tempRoot, "unrelated.bnk"), "unrelated.bnk", "unrelated.bnk", ".bnk", 128)
                ],
                CatalogPaths: [],
                Warnings: []
            );

            var orchestrator = new UnpackOrchestrator(
                new PythonEnvironmentManager(),
                audioService: fakeAudio);

            // Target a nonexistent bundle id so 0 worker jobs run, proving loose audio is skipped when OnlyBundleIds is set
            var summary = await orchestrator.RunAsync(
                new UnpackOptions
                {
                    InputPath = tempRoot,
                    OutputDir = outDir,
                    ExportTypes = ["Audio", "Sprite"],
                    DecodeWwiseAudio = true,
                    IncludeLooseAudio = true,
                    OnlyBundleIds = ["nonexistent_target_id"]
                },
                precomputedScan: precomputedScan);

            Assert.Equal(0, summary.BundlesTotal);
            Assert.Equal(0, fakeAudio.CallCount);
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    private sealed class RecordingAudioService : IWwiseAudioService
    {
        public int CallCount { get; private set; }

        public Task<List<AudioTrackManifestEntry>> DecodeAllAsync(
            IReadOnlyList<string> bnkPaths,
            IReadOnlyList<LooseAudioEntry> looseAudioFiles,
            string outputRoot,
            string vgmstreamCliPath,
            bool ignoreLoops,
            int maxConcurrency,
            Action<UnpackProgressEvent>? onProgress,
            CancellationToken ct,
            Action<UnpackLogEvent>? onLog = null)
        {
            CallCount++;
            return Task.FromResult(new List<AudioTrackManifestEntry>());
        }
    }

    [Fact]
    public void CriUsmDemuxer_InspectDemuxAndKeyParsing_WorksOnDualStreamContainer()
    {
        Assert.True(CriUsmDemuxer.TryParseKey("0x0011223344556677", out ulong k1));
        Assert.Equal(0x0011223344556677UL, k1);
        Assert.True(CriUsmDemuxer.TryParseKey("0011223344556677", out ulong k2));
        Assert.Equal(11223344556677UL, k2);
        Assert.True(CriUsmDemuxer.TryParseKey("deadbeef01", out ulong k3));
        Assert.Equal(0xdeadbeef01UL, k3);
        Assert.False(CriUsmDemuxer.TryParseKey("not-a-key", out _));
        Assert.False(CriUsmDemuxer.TryParseKey("", out _));

        string tempRoot = Path.Combine(Path.GetTempPath(), $"ubu_usm_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            string usmPath = Path.Combine(tempRoot, "VSkill_Demo.usm");
            byte[] sfvPayload = [0x00, 0x00, 0x01, 0xB3, 0x5E, 0x04, 0x38, 0x15, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x11, 0x22];
            byte[] alpPayload = [0x00, 0x00, 0x01, 0xB3, 0x5E, 0x04, 0x38, 0x15, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22];

            byte[] utfHeader = BuildTestVideoHdrUtf(
                codedW: 1504, codedH: 1080, dispW: 1500, dispH: 1080,
                fpsN: 30000, fpsD: 1000, totalFrames: 40, mpegCodec: 1);

            using (var ms = new MemoryStream())
            {
                WriteCriChunk(ms, "CRID"u8, dtype: 1, channel: 0, payload: new byte[32]);
                WriteCriChunk(ms, "@SFV"u8, dtype: 1, channel: 0, payload: utfHeader);
                WriteCriChunk(ms, "@ALP"u8, dtype: 1, channel: 0, payload: utfHeader);
                WriteCriChunk(ms, "@SFV"u8, dtype: 0, channel: 0, payload: sfvPayload);
                WriteCriChunk(ms, "@ALP"u8, dtype: 0, channel: 0, payload: alpPayload);
                WriteCriChunk(ms, "@SFV"u8, dtype: 2, channel: 0, payload: Encoding.ASCII.GetBytes("#CONTENTS END   \0"));
                WriteCriChunk(ms, "@ALP"u8, dtype: 2, channel: 0, payload: Encoding.ASCII.GetBytes("#CONTENTS END   \0"));
                File.WriteAllBytes(usmPath, ms.ToArray());
            }

            var probe = CriUsmDemuxer.Inspect(usmPath);
            Assert.True(probe.Valid);
            Assert.Equal(1504, probe.CodedWidth);
            Assert.Equal(1080, probe.CodedHeight);
            Assert.Equal(1500, probe.DisplayWidth);
            Assert.Equal(1080, probe.DisplayHeight);
            Assert.Equal(30.0, probe.FrameRate);
            Assert.Equal(40, probe.TotalFrames);
            Assert.Equal("MPEG-1", probe.VideoCodec);
            Assert.True(probe.HasAlpha);
            Assert.False(probe.IsEncrypted);

            string demuxDir = Path.Combine(tempRoot, "demux");
            var demuxed = CriUsmDemuxer.Demux(usmPath, demuxDir, decryptKey: null);
            Assert.NotNull(demuxed.VideoStreamPath);
            Assert.NotNull(demuxed.AlphaStreamPath);
            Assert.EndsWith(".m1v", demuxed.VideoStreamPath);
            Assert.Equal(sfvPayload, File.ReadAllBytes(demuxed.VideoStreamPath!));
            Assert.Equal(alpPayload, File.ReadAllBytes(demuxed.AlphaStreamPath!));
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public void BundleScanner_AndProvenance_HandleUsmVideosEndToEnd()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"ubu_usm_scan_{Guid.NewGuid():N}");
        string inDir = Path.Combine(tempRoot, "in");
        string outDir = Path.Combine(tempRoot, "out");
        Directory.CreateDirectory(inDir);
        Directory.CreateDirectory(Path.Combine(outDir, "VideoClip", "CRI_USM"));
        Directory.CreateDirectory(Path.Combine(outDir, "VideoClip", "Decoded"));

        try
        {
            byte[] fakeUsm = new byte[64];
            "CRID"u8.CopyTo(fakeUsm);
            string looseUsm = Path.Combine(inDir, "intro.usm");
            File.WriteAllBytes(looseUsm, fakeUsm);

            var dirReport = BundleScanner.Scan(inDir);
            Assert.NotNull(dirReport.LooseVideoFiles);
            Assert.Single(dirReport.LooseVideoFiles!);
            Assert.Equal(".usm", dirReport.LooseVideoFiles![0].Extension);

            var singleReport = BundleScanner.Scan(looseUsm);
            Assert.Single(singleReport.LooseVideoFiles!);
            Assert.Empty(singleReport.Warnings);

            // Verify provenance linking for extracted .usm -> transcoded .mp4
            string extractedUsm = Path.Combine(outDir, "VideoClip", "CRI_USM", "VSkill_Hero117_Max.usm");
            string decodedMp4 = Path.Combine(outDir, "VideoClip", "Decoded", "VSkill_Hero117_Max.mp4");
            File.WriteAllBytes(extractedUsm, fakeUsm);
            File.WriteAllBytes(decodedMp4, [0, 0, 0, 24, (byte)'f', (byte)'t', (byte)'y', (byte)'p']);

            BundleOutputIndexStore.MergeAndSave(outDir,
            [
                new BundleOutputRecord(
                    BundleId: "b_usm",
                    SourcePath: @"C:\Game\012408c6.bundle",
                    RelativePath: "012408c6.bundle",
                    BundleName: "012408c6.bundle",
                    LastUnpackedUtc: "2026-12-20T08:00:00Z",
                    ExportTypesUsed: ["VideoClip"],
                    ExportedCount: 1,
                    ExportedCounts: new() { ["CriUsm(.usm)"] = 1 },
                    ObjectTypes: new() { ["MonoBehaviour"] = 1 },
                    OutputDirs: ["VideoClip/CRI_USM"],
                    OutputFiles: ["VideoClip/CRI_USM/VSkill_Hero117_Max.usm"]
                )
            ]);

            BundleOutputIndexStore.AttachDecodedUsmVideos(outDir,
            [
                new VideoTranscodeManifestEntry(
                    SourceUsmFile: extractedUsm,
                    OutputRelativePath: "VideoClip/Decoded/VSkill_Hero117_Max.mp4",
                    Format: "mp4",
                    OutputBytes: 8,
                    Success: true,
                    Width: 1500,
                    Height: 1080,
                    FrameRate: 30,
                    HasAlpha: true,
                    HasAudio: false,
                    Error: null
                )
            ]);

            var loaded = BundleOutputIndexStore.Load(outDir, verifyExistsOnDisk: true);
            var rec = Assert.Single(loaded.Bundles);
            Assert.Equal(2, rec.ExportedCount);
            Assert.Contains("VideoClip/CRI_USM/VSkill_Hero117_Max.usm", rec.OutputFiles);
            Assert.Contains("VideoClip/Decoded/VSkill_Hero117_Max.mp4", rec.OutputFiles);
            Assert.Contains("VideoClip/Decoded", rec.OutputDirs);
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    private static void WriteCriChunk(Stream s, ReadOnlySpan<byte> fourCc, byte dtype, byte channel, byte[] payload)
    {
        Span<byte> hdr = stackalloc byte[32];
        hdr.Clear();
        fourCc[..4].CopyTo(hdr[..4]);
        int pad = (32 - (payload.Length % 32)) % 32;
        uint chunkSize = (uint)(24 + payload.Length + pad);
        BinaryPrimitives.WriteUInt32BigEndian(hdr[4..8], chunkSize);
        BinaryPrimitives.WriteUInt16BigEndian(hdr[8..10], 24);
        BinaryPrimitives.WriteUInt16BigEndian(hdr[10..12], (ushort)pad);
        hdr[12] = channel;
        hdr[15] = dtype;
        s.Write(hdr);
        s.Write(payload);
        if (pad > 0) s.Write(new byte[pad]);
    }

    private static byte[] BuildTestVideoHdrUtf(
        int codedW, int codedH, int dispW, int dispH, int fpsN, int fpsD, int totalFrames, byte mpegCodec)
    {
        var cols = new (string Name, uint Val)[]
        {
            ("width", (uint)codedW),
            ("height", (uint)codedH),
            ("disp_width", (uint)dispW),
            ("disp_height", (uint)dispH),
            ("framerate_n", (uint)fpsN),
            ("framerate_d", (uint)fpsD),
            ("total_frames", (uint)totalFrames),
            ("mpeg_codec", mpegCodec),
        };

        using var strings = new MemoryStream();
        strings.Write(Encoding.ASCII.GetBytes("<NULL>\0"));
        uint tableNameOff = (uint)strings.Position;
        strings.Write(Encoding.ASCII.GetBytes("VIDEO_HDRINFO\0"));
        var colNameOffs = new uint[cols.Length];
        for (int i = 0; i < cols.Length; i++)
        {
            colNameOffs[i] = (uint)strings.Position;
            strings.Write(Encoding.ASCII.GetBytes(cols[i].Name + "\0"));
        }
        byte[] strBytes = strings.ToArray();

        // @UTF body (after 8-byte "@UTF" + payloadSize):
        // header is 24 bytes, schema is cols.Length * 5 bytes (type=0x54: per-row uint32)
        int schemaLen = cols.Length * 5;
        uint rowsOffset = (uint)(24 + schemaLen);
        ushort rowWidth = (ushort)(cols.Length * 4);
        uint stringsOffset = rowsOffset + rowWidth;
        uint dataOffset = stringsOffset + (uint)strBytes.Length;

        using var body = new MemoryStream();
        byte[] u = new byte[4];
        void W32(uint v) { BinaryPrimitives.WriteUInt32BigEndian(u, v); body.Write(u, 0, 4); }
        void W16(ushort v) { BinaryPrimitives.WriteUInt16BigEndian(u, v); body.Write(u, 0, 2); }

        W32(rowsOffset);
        W32(stringsOffset);
        W32(dataOffset);
        W32(tableNameOff);
        W16((ushort)cols.Length);
        W16(rowWidth);
        W32(1); // rowCount

        for (int i = 0; i < cols.Length; i++)
        {
            body.WriteByte(0x50 | 0x04); // per-row | uint32
            W32(colNameOffs[i]);
        }
        for (int i = 0; i < cols.Length; i++)
        {
            W32(cols[i].Val);
        }
        body.Write(strBytes);

        byte[] bodyBytes = body.ToArray();
        byte[] full = new byte[8 + bodyBytes.Length];
        "@UTF"u8.CopyTo(full);
        BinaryPrimitives.WriteUInt32BigEndian(full.AsSpan(4, 4), (uint)bodyBytes.Length);
        bodyBytes.CopyTo(full.AsSpan(8));
        return full;
    }
}
