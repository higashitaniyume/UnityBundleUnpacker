using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using UnityBundleUnpacker.Core.Models;

namespace UnityBundleUnpacker.Core.WorkerBridge;

public sealed record WorkerDepSpec(
    [property: JsonPropertyName("path")] string Path,
    [property: JsonPropertyName("headerOffset")] int HeaderOffset
);

public sealed record WorkerJobRequest(
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("jobId")] int JobId,
    [property: JsonPropertyName("bundlePath")] string BundlePath,
    [property: JsonPropertyName("bundleName")] string BundleName,
    [property: JsonPropertyName("relativePath")] string RelativePath,
    [property: JsonPropertyName("headerOffset")] int HeaderOffset,
    [property: JsonPropertyName("deps")] List<WorkerDepSpec> Deps,
    [property: JsonPropertyName("catalogEntries")] List<CatalogAssetEntry> CatalogEntries,
    [property: JsonPropertyName("outRoot")] string OutRoot,
    [property: JsonPropertyName("exportTypes")] List<string> ExportTypes,
    [property: JsonPropertyName("pngCompress")] int PngCompress,
    [property: JsonPropertyName("keepStrippedBundles")] bool KeepStrippedBundles,
    [property: JsonPropertyName("decryptPlugin")] string? DecryptPlugin
);

public sealed record WorkerErrorItem(
    [property: JsonPropertyName("assetType")] string? AssetType,
    [property: JsonPropertyName("pathId")] string? PathId,
    [property: JsonPropertyName("message")] string Message
);

public sealed record WorkerProgressItem(
    int JobId,
    string Bundle,
    string Stage,
    int Completed,
    int Total,
    int Exported,
    string? CurrentAsset,
    string? Detail
);

public sealed record WorkerJobResult(
    int JobId,
    string Bundle,
    Dictionary<string, int> Exported,
    Dictionary<string, int> Skipped,
    Dictionary<string, int> ObjectTypes,
    List<string> ExtractedBanks,
    List<WorkerErrorItem> Errors,
    bool WorkerCrashed,
    List<string>? ExportedFiles = null,
    List<string>? OutputDirs = null,
    bool ExportedFilesTruncated = false,
    List<string>? ExtractedUsms = null
);

/// <summary>
/// Supervises N persistent Python UnityPy worker processes communicating via NDJSON over stdin/stdout.
/// Provides crash isolation (auto-respawns a dead worker without aborting the queue) and clean cancellation.
/// </summary>
public sealed class PythonWorkerPool : IAsyncDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly string _pythonExe;
    private readonly string _workerScriptPath;
    private readonly int _workerCount;
    private readonly List<WorkerProcess> _workers = [];
    private readonly string?[] _activeSlots;

    public PythonWorkerPool(string pythonExe, string workerScriptPath, int workerCount)
    {
        _pythonExe = pythonExe;
        _workerScriptPath = workerScriptPath;
        _workerCount = Math.Max(1, workerCount);
        _activeSlots = new string?[_workerCount];
    }

    public List<string> GetActiveItemsSnapshot()
    {
        var list = new List<string>(_activeSlots.Length);
        for (int i = 0; i < _activeSlots.Length; i++)
        {
            string? slot = Volatile.Read(ref _activeSlots[i]);
            if (slot is not null) list.Add(slot);
        }
        return list;
    }

    public async Task<List<WorkerJobResult>> RunAllAsync(
        IReadOnlyList<WorkerJobRequest> jobs,
        Action<WorkerJobResult>? onJobCompleted,
        CancellationToken ct,
        Action<int, WorkerJobRequest, List<string>>? onJobStarted = null,
        Action<int, WorkerProgressItem, List<string>>? onJobProgress = null)
    {
        if (jobs.Count == 0) return [];

        int actualWorkers = Math.Min(_workerCount, jobs.Count);
        var queue = new ConcurrentQueue<WorkerJobRequest>(jobs);
        var results = new ConcurrentBag<WorkerJobResult>();
        for (int i = 0; i < _activeSlots.Length; i++)
            Volatile.Write(ref _activeSlots[i], null);

        var tasks = new List<Task>(actualWorkers);
        for (int i = 0; i < actualWorkers; i++)
        {
            int workerIndex = i;
            tasks.Add(Task.Run(() => RunWorkerLoopAsync(workerIndex, queue, results, onJobStarted, onJobProgress, onJobCompleted, ct), ct));
        }

        await Task.WhenAll(tasks).ConfigureAwait(false);
        ct.ThrowIfCancellationRequested();
        return results.OrderBy(r => r.JobId).ToList();
    }

    private async Task RunWorkerLoopAsync(
        int workerIndex,
        ConcurrentQueue<WorkerJobRequest> queue,
        ConcurrentBag<WorkerJobResult> results,
        Action<int, WorkerJobRequest, List<string>>? onJobStarted,
        Action<int, WorkerProgressItem, List<string>>? onJobProgress,
        Action<WorkerJobResult>? onJobCompleted,
        CancellationToken ct)
    {
        WorkerProcess? proc = null;
        try
        {
            while (!ct.IsCancellationRequested && queue.TryDequeue(out var job))
            {
                string depHint = job.Deps.Count > 0 ? $" (+{job.Deps.Count} 依赖)" : "";
                Volatile.Write(ref _activeSlots[workerIndex], $"[W{workerIndex + 1}] {job.RelativePath}{depHint}");
                onJobStarted?.Invoke(workerIndex, job, GetActiveItemsSnapshot());

                if (proc is null || !proc.IsAlive)
                {
                    proc?.Dispose();
                    proc = await SpawnWorkerAsync(ct).ConfigureAwait(false);
                    lock (_workers) _workers.Add(proc);
                }

                WorkerJobResult res;
                try
                {
                    res = await proc.ExecuteJobAsync(
                        job,
                        prog =>
                        {
                            string slotText = prog.Total > 0
                                ? $"[W{workerIndex + 1}] {job.BundleName} · {prog.Completed}/{prog.Total}" +
                                  (!string.IsNullOrWhiteSpace(prog.CurrentAsset) ? $" ({prog.CurrentAsset})" : "")
                                : $"[W{workerIndex + 1}] {job.BundleName} · {prog.Detail ?? prog.Stage}";
                            Volatile.Write(ref _activeSlots[workerIndex], slotText);
                            onJobProgress?.Invoke(workerIndex, prog, GetActiveItemsSnapshot());
                        },
                        ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    proc.ForceKill();
                    throw;
                }
                catch (Exception ex)
                {
                    // Worker crashed or protocol broke: isolate to this single bundle and respawn on next job
                    string stderrTail = proc.GetStderrTail();
                    string detail = string.IsNullOrWhiteSpace(stderrTail) ? ex.Message : $"{ex.Message} | stderr: {stderrTail}";
                    proc.Dispose();
                    proc = null;

                    res = new WorkerJobResult(
                        JobId: job.JobId,
                        Bundle: job.RelativePath,
                        Exported: new(),
                        Skipped: new(),
                        ObjectTypes: new(),
                        ExtractedBanks: [],
                        Errors: [new WorkerErrorItem("WORKER_CRASH", null, detail)],
                        WorkerCrashed: true
                    );
                }
                finally
                {
                    Volatile.Write(ref _activeSlots[workerIndex], null);
                }

                results.Add(res);
                onJobCompleted?.Invoke(res);
            }
        }
        finally
        {
            Volatile.Write(ref _activeSlots[workerIndex], null);
            if (proc is not null)
            {
                await proc.ShutdownGracefullyAsync().ConfigureAwait(false);
                proc.Dispose();
            }
        }
    }

    private async Task<WorkerProcess> SpawnWorkerAsync(CancellationToken ct)
    {
        var wp = new WorkerProcess(_pythonExe, _workerScriptPath);
        try
        {
            await wp.StartAndWaitReadyAsync(ct).ConfigureAwait(false);
            return wp;
        }
        catch
        {
            wp.ForceKill();
            wp.Dispose();
            throw;
        }
    }

    public ValueTask DisposeAsync()
    {
        lock (_workers)
        {
            foreach (var w in _workers)
            {
                w.ForceKill();
                w.Dispose();
            }
            _workers.Clear();
        }
        return ValueTask.CompletedTask;
    }

    private sealed class WorkerProcess : IDisposable
    {
        private readonly string _pythonExe;
        private readonly string _workerScriptPath;
        private readonly ConcurrentQueue<string> _stderrLines = new();
        private Process? _process;
        private bool _disposed;

        public WorkerProcess(string pythonExe, string workerScriptPath)
        {
            _pythonExe = pythonExe;
            _workerScriptPath = workerScriptPath;
        }

        public bool IsAlive => _process is not null && !_process.HasExited;

        public async Task StartAndWaitReadyAsync(CancellationToken ct)
        {
            var psi = new ProcessStartInfo
            {
                FileName = _pythonExe,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardInputEncoding = new UTF8Encoding(false),
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = Path.GetDirectoryName(_workerScriptPath) ?? AppContext.BaseDirectory
            };
            psi.ArgumentList.Add("-u");
            psi.ArgumentList.Add(_workerScriptPath);
            psi.Environment["PYTHONUTF8"] = "1";
            psi.Environment["PYTHONIOENCODING"] = "utf-8";

            _process = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start Python worker process.");
            _process.ErrorDataReceived += (_, e) =>
            {
                if (e.Data is null) return;
                _stderrLines.Enqueue(e.Data);
                while (_stderrLines.Count > 30) _stderrLines.TryDequeue(out string? _);
            };
            _process.BeginErrorReadLine();

            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(30));

            string? line = await _process.StandardOutput.ReadLineAsync(timeoutCts.Token).ConfigureAwait(false);
            if (line is null)
            {
                throw new InvalidOperationException($"Python worker exited before ready handshake. stderr: {GetStderrTail()}");
            }

            using var doc = JsonDocument.Parse(line);
            string? type = doc.RootElement.TryGetProperty("type", out var t) ? t.GetString() : null;
            if (type != "ready")
            {
                throw new InvalidOperationException($"Unexpected handshake from worker: {line}");
            }
        }

        public async Task<WorkerJobResult> ExecuteJobAsync(
            WorkerJobRequest job,
            Action<WorkerProgressItem>? onProgress,
            CancellationToken ct)
        {
            if (_process is null || _process.HasExited)
                throw new InvalidOperationException("Worker process is not running.");

            string json = JsonSerializer.Serialize(job, JsonOpts);
            await _process.StandardInput.WriteLineAsync(json.AsMemory(), ct).ConfigureAwait(false);
            await _process.StandardInput.FlushAsync(ct).ConfigureAwait(false);

            while (true)
            {
                string? line = await _process.StandardOutput.ReadLineAsync(ct).ConfigureAwait(false);
                if (line is null)
                {
                    throw new IOException($"Worker terminated unexpectedly while processing {job.RelativePath}.");
                }

                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                string? mtype = root.TryGetProperty("type", out var te) ? te.GetString() : null;
                if (mtype == "progress")
                {
                    if (onProgress is not null)
                    {
                        var prog = new WorkerProgressItem(
                            JobId: root.TryGetProperty("jobId", out var jEl) && jEl.TryGetInt32(out int jv) ? jv : job.JobId,
                            Bundle: root.TryGetProperty("bundle", out var bEl) ? (bEl.GetString() ?? job.RelativePath) : job.RelativePath,
                            Stage: root.TryGetProperty("stage", out var sEl) ? (sEl.GetString() ?? "export") : "export",
                            Completed: root.TryGetProperty("completed", out var cEl) && cEl.TryGetInt32(out int cv) ? cv : 0,
                            Total: root.TryGetProperty("total", out var tEl) && tEl.TryGetInt32(out int tv) ? tv : 0,
                            Exported: root.TryGetProperty("exported", out var eEl) && eEl.TryGetInt32(out int ev) ? ev : 0,
                            CurrentAsset: root.TryGetProperty("currentAsset", out var aEl) && aEl.ValueKind == JsonValueKind.String ? aEl.GetString() : null,
                            Detail: root.TryGetProperty("detail", out var dEl) && dEl.ValueKind == JsonValueKind.String ? dEl.GetString() : null
                        );
                        onProgress(prog);
                    }
                    continue;
                }

                if (mtype != "result")
                {
                    throw new InvalidOperationException($"Unexpected worker message: {line}");
                }

                return new WorkerJobResult(
                    JobId: root.GetProperty("jobId").GetInt32(),
                    Bundle: root.GetProperty("bundle").GetString() ?? job.RelativePath,
                    Exported: root.TryGetProperty("exported", out var exEl)
                        ? (JsonSerializer.Deserialize<Dictionary<string, int>>(exEl.GetRawText(), JsonOpts) ?? new())
                        : new(),
                    Skipped: root.TryGetProperty("skipped", out var skEl)
                        ? (JsonSerializer.Deserialize<Dictionary<string, int>>(skEl.GetRawText(), JsonOpts) ?? new())
                        : new(),
                    ObjectTypes: root.TryGetProperty("objectTypes", out var otEl)
                        ? (JsonSerializer.Deserialize<Dictionary<string, int>>(otEl.GetRawText(), JsonOpts) ?? new())
                        : new(),
                    ExtractedBanks: root.TryGetProperty("extractedBanks", out var ebEl)
                        ? (JsonSerializer.Deserialize<List<string>>(ebEl.GetRawText(), JsonOpts) ?? [])
                        : [],
                    Errors: root.TryGetProperty("errors", out var erEl)
                        ? (JsonSerializer.Deserialize<List<WorkerErrorItem>>(erEl.GetRawText(), JsonOpts) ?? [])
                        : [],
                    WorkerCrashed: false,
                    ExportedFiles: root.TryGetProperty("exportedFiles", out var efEl)
                        ? (JsonSerializer.Deserialize<List<string>>(efEl.GetRawText(), JsonOpts) ?? [])
                        : [],
                    OutputDirs: root.TryGetProperty("outputDirs", out var odEl)
                        ? (JsonSerializer.Deserialize<List<string>>(odEl.GetRawText(), JsonOpts) ?? [])
                        : [],
                    ExportedFilesTruncated: root.TryGetProperty("exportedFilesTruncated", out var trEl) && trEl.ValueKind == JsonValueKind.True,
                    ExtractedUsms: root.TryGetProperty("extractedUsms", out var euEl)
                        ? (JsonSerializer.Deserialize<List<string>>(euEl.GetRawText(), JsonOpts) ?? [])
                        : []
                );
            }
        }

        public async Task ShutdownGracefullyAsync()
        {
            if (_process is null || _process.HasExited) return;
            try
            {
                await _process.StandardInput.WriteLineAsync("{\"type\":\"shutdown\"}").ConfigureAwait(false);
                await _process.StandardInput.FlushAsync(CancellationToken.None).ConfigureAwait(false);
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await _process.WaitForExitAsync(cts.Token).ConfigureAwait(false);
            }
            catch
            {
                ForceKill();
            }
        }

        public void ForceKill()
        {
            try
            {
                if (_process is not null && !_process.HasExited)
                    _process.Kill(entireProcessTree: true);
            }
            catch
            {
                // Ignore kill race
            }
        }

        public string GetStderrTail() => string.Join(" | ", _stderrLines.TakeLast(6));

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            ForceKill();
            _process?.Dispose();
            _process = null;
        }
    }
}
