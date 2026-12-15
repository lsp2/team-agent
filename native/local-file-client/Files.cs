using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace TeamAgent.LocalFiles
{
    internal static class Files
    {
        private const string Trash = ".team-agent-trash";
        private const uint Attributes = 0x80;
        private const uint GenericRead = 0x80000000;
        private const uint ShareReadWrite = 3;
        private const uint OpenExisting = 3;
        private const uint NoFollow = 0x00200000;
        private const uint BackupSemantics = 0x02000000;
        private const uint Reparse = 0x400;
        private const uint DirectoryFlag = 0x10;
        private const long OfficeLimit = 32L * 1024 * 1024;
        private const long CopyLimit = 512L * 1024 * 1024;

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInfoWin
        {
            public uint Flags;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint Serial, HighSize, LowSize, Links, HighIndex, LowIndex;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfoWin metadata);

        private static SafeFileHandle OpenChecked(string path, uint access, bool directory)
        {
            var handle = CreateFile(path, access, ShareReadWrite, IntPtr.Zero, OpenExisting,
                NoFollow | BackupSemantics, IntPtr.Zero);
            FileInfoWin information;
            if (handle.IsInvalid || !GetFileInformationByHandle(handle, out information))
            {
                handle.Dispose();
                throw new FileRequestException("目标文件或目录不可用");
            }
            if ((information.Flags & Reparse) != 0 || ((information.Flags & DirectoryFlag) != 0) != directory ||
                (!directory && information.Links != 1))
            {
                handle.Dispose();
                throw new FileRequestException("连接器仅允许访问普通文件和目录");
            }
            return handle;
        }

        private sealed class ParentLocks : IDisposable
        {
            private readonly List<SafeFileHandle> handles = new List<SafeFileHandle>();

            internal ParentLocks(string directory)
            {
                var path = Path.GetPathRoot(directory);
                try
                {
                    handles.Add(OpenChecked(path, Attributes, true));
                    foreach (var part in directory.Substring(path.Length).Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries))
                    {
                        path = Path.Combine(path, part);
                        handles.Add(OpenChecked(path, Attributes, true));
                    }
                }
                catch
                {
                    Dispose();
                    throw;
                }
            }

            public void Dispose()
            {
                for (var i = handles.Count - 1; i >= 0; --i) handles[i].Dispose();
            }
        }

        internal static string ValidateRoot(string input)
        {
            var path = Path.GetFullPath(input).TrimEnd('\\');
            if (path.Length < 4 || !Regex.IsMatch(path, @"\A[A-Za-z]:\\") || path.Length > 200)
                throw new FileRequestException("请选择本机磁盘下的普通子目录");
            var drive = new DriveInfo(Path.GetPathRoot(path));
            if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable)
                throw new FileRequestException("首版支持本机固定或可移动磁盘");
            var windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd('\\');
            if (path.Equals(windows, StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith(windows + "\\", StringComparison.OrdinalIgnoreCase))
                throw new FileRequestException("系统目录不能作为授权目录");
            using (new ParentLocks(path)) return path;
        }

        private static string Resolve(Root root, string relative)
        {
            if (relative.Length == 0) return root.Path;
            var parts = relative.Replace('/', '\\').Split('\\');
            var result = root.Path;
            foreach (var part in parts)
            {
                if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                    part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    part.Equals(Trash, StringComparison.OrdinalIgnoreCase) ||
                    Regex.IsMatch(part, @"\A(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[. ]|\z)", RegexOptions.IgnoreCase))
                    throw new FileRequestException("请在授权目录下填写普通相对路径");
                result = Path.Combine(result, part);
            }
            if (result.Length > 245) throw new FileRequestException("路径太长，请使用更短的文件名");
            return result;
        }

        private static Root SelectRoot(Request request, string field)
        {
            var id = request.Text(field);
            var root = request.Roots.FirstOrDefault(item => item.Id == id);
            if (root == null) throw new FileRequestException("该目录未授权，请先获取目录列表");
            return root;
        }

        private static FileAttributes? Existing(string path)
        {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        private static bool IsDirectory(FileAttributes attributes) { return (attributes & FileAttributes.Directory) != 0; }

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new FileRequestException(message);
        }

        private static FileStream ReadFile(string file)
        {
            return new FileStream(OpenChecked(file, GenericRead, false), FileAccess.Read);
        }

        internal static object Execute(Request request)
        {
            if (request.Tool == "local_file_manage" && request.Operation == "roots")
                return Result("授权目录", request.Roots.Select(item =>
                    item.Id + "  " + item.Alias + "  读取" + (item.Write ? "、写入" : "") + (item.Delete ? "、删除/移动" : "")));

            var root = SelectRoot(request, "root");
            var relative = request.Text("path");
            var path = Resolve(root, relative);
            var operation = request.Operation;
            if (request.Tool == "local_file_manage" && operation == "list")
            {
                using (new ParentLocks(path)) return List(path, request.Number("offset"));
            }
            Require(relative.Length != 0, "请指定相对文件或子目录路径");

            using (new ParentLocks(Path.GetDirectoryName(path)))
            {
                if (request.Tool != "local_file_manage") return EditOffice(request, root, path);
                switch (operation)
                {
                    case "read":
                        Require(new[] { ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".log", ".ini", ".yaml", ".yml" }
                            .Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase), "请选择文本文件，Office 文档请使用对应工具");
                        using (var reader = new StreamReader(ReadFile(path), new UTF8Encoding(false, true), true))
                            return ReadText(reader, request.Number("offset"));
                    case "mkdir":
                        Require(root.Write, "目录仅允许读取");
                        Require(!Existing(path).HasValue, "该位置已有文件或目录");
                        request.CheckAccess();
                        Directory.CreateDirectory(path);
                        return new { name = "已创建目录", text = relative };
                    case "write":
                        Require(root.Write, "目录仅允许读取");
                        Require(new[] { ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".log", ".ini", ".yaml", ".yml" }
                            .Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase), "只能写入文本类型或使用对应的 Office 工具");
                        Require(request.Arguments.ContainsKey("text"), "请提供要写入的文本");
                        return Save(request, path, temp => File.WriteAllText(temp, request.Text("text"), new UTF8Encoding(false)));
                    case "copy":
                    case "move":
                        return Transfer(request, root, path, operation == "move");
                    case "delete":
                        return Delete(request, root, path);
                    default:
                        throw new FileRequestException("未知的文件操作");
                }
            }
        }

        private static object List(string path, int offset)
        {
            var entries = System.IO.Directory.EnumerateFileSystemEntries(path)
                .Where(entry => !Path.GetFileName(entry).Equals(Trash, StringComparison.OrdinalIgnoreCase))
                .Select(entry => new { Name = Path.GetFileName(entry), Flags = Existing(entry) })
                .Where(entry => entry.Flags.HasValue && (entry.Flags.Value & FileAttributes.ReparsePoint) == 0)
                .OrderBy(entry => entry.Name, StringComparer.OrdinalIgnoreCase)
                .Skip(offset).Take(21).ToList();
            var result = entries.Take(20).Select(entry => (IsDirectory(entry.Flags.Value) ? "目录  " : "文件  ") + entry.Name).ToList();
            if (entries.Count > 20) result.Add("下一页 offset=" + (offset + 20));
            return Result("目录内容", result);
        }

        private static object ReadText(TextReader reader, int offset)
        {
            var buffer = new char[5501];
            var remaining = Math.Min(offset, 1000000);
            while (remaining > 0)
            {
                var amount = reader.ReadBlock(buffer, 0, Math.Min(remaining, buffer.Length));
                if (amount == 0) break;
                remaining -= amount;
            }
            var count = reader.ReadBlock(buffer, 0, buffer.Length);
            var text = new String(buffer, 0, Math.Min(count, 5500));
            if (text.IndexOf('\0') >= 0) throw new FileRequestException("该文件不是可读取的文本，Office 文档请使用对应工具");
            if (count > 5500) text += "\n还有内容，下一次 offset=" + (offset + 5500);
            return new { name = "读取文件", text = text };
        }

        private static object Transfer(Request request, Root root, string path, bool move)
        {
            var destination = request.Text("destination");
            var destinationRoot = request.Text("destination_root").Length == 0 ? root : SelectRoot(request, "destination_root");
            var target = Resolve(destinationRoot, destination);
            Require(destination.Length != 0 && destinationRoot.Write, "请选择有写权限的目标目录和相对路径");
            Require(!move || root.Delete, "源目录未授予移动权限");
            var attributes = Existing(path);
            Require(attributes.HasValue, "目标文件不存在");
            using (new ParentLocks(Path.GetDirectoryName(target)))
            {
                Require(!Existing(target).HasValue, "目标位置已有文件或目录");
                if (move)
                {
                    var directory = IsDirectory(attributes.Value);
                    using (OpenChecked(path, Attributes, directory)) { }
                    request.Confirm("将文件或目录移动到 " + destinationRoot.Alias, request.Text("path") + " → " + destination);
                    using (OpenChecked(path, Attributes, directory)) { }
                    if (directory) Directory.Move(path, target);
                    else File.Move(path, target);
                    return new { name = "已移动", text = destination };
                }
                using (var source = ReadFile(path))
                {
                    Require(source.Length <= CopyLimit, "文件超过 512 MiB 复制上限");
                    return Save(request, target, temp => {
                        using (var output = File.Create(temp))
                        {
                            var buffer = new byte[128 * 1024];
                            int count;
                            long bytes = 0;
                            while ((count = source.Read(buffer, 0, buffer.Length)) != 0)
                            {
                                request.CheckAccess();
                                bytes += count;
                                Require(bytes <= CopyLimit, "文件超过 512 MiB 复制上限");
                                output.Write(buffer, 0, count);
                            }
                        }
                    }, false);
                }
            }
        }

        private static object Delete(Request request, Root root, string path)
        {
            Require(root.Delete, "目录未授予删除权限");
            var attributes = Existing(path);
            Require(attributes.HasValue, "目标不存在");
            var directory = IsDirectory(attributes.Value);
            using (OpenChecked(path, Attributes, directory)) { }
            request.Confirm("移入目录内的可恢复区", root.Alias + " / " + request.Text("path"));
            var trash = Path.Combine(root.Path, Trash);
            Directory.CreateDirectory(trash);
            using (new ParentLocks(trash))
            {
                var bin = Path.Combine(trash, DateTime.UtcNow.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture)
                    + "-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                Directory.CreateDirectory(bin);
                using (new ParentLocks(bin))
                {
                    using (OpenChecked(path, Attributes, directory)) { }
                    var destination = Path.Combine(bin, Path.GetFileName(path));
                    request.CheckAccess();
                    if (directory) Directory.Move(path, destination);
                    else File.Move(path, destination);
                }
            }
            return new { name = "已移入可恢复区", text = request.Text("path") };
        }

        private static object Save(Request request, string path, Action<string> writer, bool replace = true)
        {
            var exists = Existing(path).HasValue;
            DateTime stamp = DateTime.MinValue;
            if (exists)
            {
                Require(replace, "目标文件已存在");
                using (OpenChecked(path, Attributes, false)) stamp = File.GetLastWriteTimeUtc(path);
                request.Confirm("替换现有文件", request.Text("path"));
            }

            var temp = Path.Combine(Path.GetDirectoryName(path), "." + Guid.NewGuid().ToString("N").Substring(0, 12) + ".tmp");
            try
            {
                using (new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
                writer(temp);
                request.CheckAccess();
                if (exists)
                {
                    using (OpenChecked(path, Attributes, false))
                        Require(File.GetLastWriteTimeUtc(path) == stamp, "文件已被其他程序修改，请重新读取");
                    File.Replace(temp, path, null);
                }
                else File.Move(temp, path);
                return new { name = "已保存文件", text = Path.GetFileName(path) };
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        private static object EditOffice(Request request, Root root, string path)
        {
            var kind = Office.FileExtension(request.Tool);
            Require(String.Equals(Path.GetExtension(path), kind, StringComparison.OrdinalIgnoreCase),
                "请选择对应的 Office 文件格式");
            if (request.Operation == "read" || request.Operation == "sheets")
            {
                using (var source = ReadFile(path))
                {
                    Require(source.Length <= OfficeLimit, "Office 文档超过 32 MiB 处理上限");
                    return Office.Read(source, request);
                }
            }
            Require(root.Write, "目录仅允许读取");
            if (request.Operation == "create")
            {
                return Save(request, path, temp => Office.Write(Office.Template(request.Tool), temp, request), false);
            }
            return Save(request, path, temp => {
                using (var source = ReadFile(path))
                {
                    Require(source.Length <= OfficeLimit, "Office 文档超过 32 MiB 处理上限");
                    Office.Write(source, temp, request);
                }
            });
        }

        internal static object Result(string name, IEnumerable<string> lines)
        {
            var text = String.Join("\n", lines);
            if (text.Length > 7500) text = text.Substring(0, 7500) + "\n结果已截断，请缩小读取范围";
            return new { name = name, text = text };
        }
    }
}
