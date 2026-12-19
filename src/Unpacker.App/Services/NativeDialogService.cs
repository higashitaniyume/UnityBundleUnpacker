using System.Diagnostics;
using System.IO;
using System.Windows;
using Microsoft.Win32;

namespace UnityBundleUnpacker.App.Services;

public sealed class NativeDialogService
{
    public (bool Selected, string? Path) PickFolder(Window owner, string title, string? initialDir = null)
    {
        var dlg = new OpenFolderDialog { Title = title };
        if (!string.IsNullOrWhiteSpace(initialDir) && Directory.Exists(initialDir))
            dlg.InitialDirectory = initialDir;
        bool ok = dlg.ShowDialog(owner) == true;
        return (ok, ok ? dlg.FolderName : null);
    }

    public (bool Selected, string? Path) PickFile(Window owner, string title, string filter)
    {
        var dlg = new OpenFileDialog { Title = title, Filter = filter };
        bool ok = dlg.ShowDialog(owner) == true;
        return (ok, ok ? dlg.FileName : null);
    }

    public bool OpenInExplorer(string path, bool selectFile = false)
    {
        if (string.IsNullOrWhiteSpace(path)) return false;
        if (selectFile && File.Exists(path))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true });
            return true;
        }
        if (Directory.Exists(path) || File.Exists(path))
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            return true;
        }
        return false;
    }

    public void OpenHttpsUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !uri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("只允许打开 https:// 链接。");
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
}
