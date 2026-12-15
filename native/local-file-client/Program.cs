using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace TeamAgent.LocalFiles
{
    public sealed class Root
    {
        public string Id { get; set; }
        public string Path { get; set; }
        public string Alias { get; set; }
        public bool Write { get; set; }
        public bool Delete { get; set; }
    }

    internal static class Program
    {
        private const string ExtensionOrigin = "chrome-extension://kelllbjpaknklfkgdloohkcohdceiknm/";
        private const string HostName = "com.team_agent.local_files";
        private const int MessageLimit = 128 * 1024;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer {
            MaxJsonLength = MessageLimit, RecursionLimit = 24,
        };

        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length == 0 || (args.Length == 1 && args[0] == "--install"))
            {
                WindowsInstall();
                return;
            }
            if (args.Length == 2 && args[0] == "--settings")
            {
                Application.EnableVisualStyles();
                var context = (Dictionary<string, object>)Json.DeserializeObject(
                    Encoding.UTF8.GetString(Convert.FromBase64String(args[1])));
                SettingsWindow.ShowFor(Scope(context), Text(context, "origin"), Account(context));
                return;
            }
            if (!String.Equals(args[0].TrimEnd('/') + "/", ExtensionOrigin, StringComparison.Ordinal))
                return;

            using (var input = new BinaryReader(Console.OpenStandardInput()))
            using (var output = new BinaryWriter(Console.OpenStandardOutput()))
            {
                object result;
                try
                {
                    var length = input.ReadInt32();
                    if (length < 1 || length > MessageLimit) throw new FileRequestException("任务消息过大");
                    var bytes = input.ReadBytes(length);
                    if (bytes.Length != length) return;
                    var message = (Dictionary<string, object>)Json.DeserializeObject(Encoding.UTF8.GetString(bytes));
                    result = Handle(message);
                }
                catch (FileRequestException e) { result = new { error = e.Message }; }
                catch (UnauthorizedAccessException) { result = new { error = "当前 Windows 用户无法访问该文件或目录" }; }
                catch (IOException) { result = new { error = "文件不可用、正在使用或已变更，请检查本机文件状态" }; }
                catch (Exception) { result = new { error = "本机客户端无法处理此文件或请求" }; }
                var reply = Encoding.UTF8.GetBytes(Json.Serialize(result));
                output.Write(reply.Length);
                output.Write(reply);
                output.Flush();
            }
        }

        private static object Handle(Dictionary<string, object> message)
        {
            var scope = Scope(message);
            var type = Text(message, "type");
            if (type == "settings")
            {
                var payload = Convert.ToBase64String(Encoding.UTF8.GetBytes(Json.Serialize(new {
                    origin = Text(message, "origin"), account = Account(message),
                })));
                Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--settings " + payload) { UseShellExecute = false });
                return new { opened = true };
            }
            if (type == "status") return new { connected = Load(scope).Count > 0, version = ClientVersion() };
            if (type != "execute" || Text(message, "action") != "local_file")
                throw new FileRequestException("未知的本地文件操作");

            var request = new Request(message);
            request.CheckExpiry();
            using (var mutex = new Mutex(false, @"Local\TeamAgentLocalFilesOperations"))
            {
                var acquired = false;
                try
                {
                    try { acquired = mutex.WaitOne(TimeSpan.FromSeconds(6)); }
                    catch (AbandonedMutexException) { acquired = true; }
                    if (!acquired) throw new FileRequestException("本机正在处理其他文件，请稍后重试");
                    request.Scope = scope;
                    request.Roots = Load(scope);
                    request.CheckExpiry();
                    return Files.Execute(request);
                }
                finally { if (acquired) mutex.ReleaseMutex(); }
            }
        }

        private static void WindowsInstall()
        {
            try
            {
                var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "TeamAgent", "LocalFiles");
                Directory.CreateDirectory(home);
                var executable = Path.Combine(home, "TeamAgent.LocalFiles.exe");
                var source = Application.ExecutablePath;
                if (!String.Equals(Path.GetFullPath(source), executable, StringComparison.OrdinalIgnoreCase))
                    File.Copy(source, executable, true);
                var extension = Path.Combine(home, "extension");
                InstallExtension(extension);
                var manifest = Path.Combine(home, "host.json");
                File.WriteAllText(manifest, Json.Serialize(new {
                    name = HostName, description = "Team Agent Local Files", path = executable,
                    type = "stdio", allowed_origins = new[] { ExtensionOrigin },
                }), new UTF8Encoding(false));
                using (var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(
                    @"Software\Google\Chrome\NativeMessagingHosts\" + HostName))
                    key.SetValue(null, manifest);
                MessageBox.Show("客户端已安装。普通 Chrome 请打开 chrome://extensions/，启用开发者模式，"
                    + "选择加载已解压的扩展程序并选择以下目录。已加载过该目录时，点击扩展的重新加载。\n\n" + extension,
                    "本地文件连接器", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception)
            {
                MessageBox.Show("安装失败。请关闭正在调用本地文件客户端的任务后重试。",
                    "本地文件连接器", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Environment.ExitCode = 1;
            }
        }

        internal static Stream Resource(string name)
        {
            var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("TeamAgent." + name);
            if (resource == null) throw new FileRequestException("客户端安装文件不完整");
            return resource;
        }

        private static string ClientVersion()
        {
            using (var reader = new StreamReader(Resource("ExtensionManifest"), Encoding.UTF8))
                return Text((Dictionary<string, object>)Json.DeserializeObject(reader.ReadToEnd()), "version");
        }

        private static void InstallExtension(string directory)
        {
            Directory.CreateDirectory(directory);
            using (var archive = new ZipArchive(Resource("Extension"), ZipArchiveMode.Read))
            {
                foreach (var entry in archive.Entries)
                {
                    if (entry.Length == 0 || !Regex.IsMatch(entry.FullName, @"\A[a-zA-Z0-9_.-]+\z") ||
                        entry.FullName == "." || entry.FullName == "..")
                        throw new FileRequestException("扩展安装文件无效");
                    var destination = Path.Combine(directory, entry.FullName);
                    var temp = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
                    try
                    {
                        using (var source = entry.Open())
                        using (var target = new FileStream(temp, FileMode.CreateNew)) source.CopyTo(target);
                        if (File.Exists(destination)) File.Replace(temp, destination, null);
                        else File.Move(temp, destination);
                    }
                    finally { if (File.Exists(temp)) File.Delete(temp); }
                }
            }
        }

        internal static string Text(Dictionary<string, object> data, string field, string fallback = "")
        {
            object value;
            if (!data.TryGetValue(field, out value) || value == null) return fallback;
            var text = value as string;
            if (text == null || text.Length > 16000) throw new FileRequestException("请求字段无效");
            return text;
        }

        private static string[] Account(Dictionary<string, object> data)
        {
            object entry;
            if (!data.TryGetValue("account", out entry)) throw new FileRequestException("缺少工作台账号");
            var items = entry as object[];
            if (items == null || items.Length != 2 ||
                items.Any(value => !(value is string) || !Regex.IsMatch((string)value, @"\A[a-zA-Z0-9_-]{1,64}\z")))
                throw new FileRequestException("工作台账号无效");
            return items.Cast<string>().ToArray();
        }

        private static string Scope(Dictionary<string, object> data)
        {
            Uri uri;
            if (!Uri.TryCreate(Text(data, "origin"), UriKind.Absolute, out uri) ||
                (uri.Scheme != "https" && uri.Scheme != "http") || uri.UserInfo.Length != 0 ||
                uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0)
                throw new FileRequestException("工作台地址无效");
            using (var sha = SHA256.Create())
            {
                var id = uri.GetLeftPart(UriPartial.Authority) + "\n" + String.Join("\n", Account(data));
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(id))).Replace("-", "");
            }
        }

        private static string SettingsPath(string scope)
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "TeamAgent", "LocalFiles", "grants", scope + ".json");
        }

        internal static List<Root> Load(string scope)
        {
            var path = SettingsPath(scope);
            if (!File.Exists(path)) return new List<Root>();
            using (var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            using (var reader = new StreamReader(stream, Encoding.UTF8))
                return Json.Deserialize<List<Root>>(reader.ReadToEnd());
        }

        internal static void Save(string scope, List<Root> roots)
        {
            var path = SettingsPath(scope);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, Json.Serialize(roots), new UTF8Encoding(false));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }

    internal sealed class FileRequestException : Exception
    {
        internal FileRequestException(string message) : base(message) { }
    }

    internal sealed class Request
    {
        private readonly DateTimeOffset expires;
        internal readonly string Tool;
        internal readonly string Operation;
        internal readonly Dictionary<string, object> Arguments;
        internal List<Root> Roots;
        internal string Scope;

        internal Request(Dictionary<string, object> message)
        {
            if (!Regex.IsMatch(Program.Text(message, "job_id"), @"\A[a-f0-9]{32}\z") ||
                !DateTimeOffset.TryParse(Program.Text(message, "expires_at"), CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out expires) || expires > DateTimeOffset.UtcNow.AddMinutes(2))
                throw new FileRequestException("任务标识或有效期不正确");
            Tool = Program.Text(message, "tool");
            object arguments;
            if (!message.TryGetValue("arguments", out arguments) || !(arguments is Dictionary<string, object>))
                throw new FileRequestException("任务参数无效");
            Arguments = (Dictionary<string, object>)arguments;
            Operation = Text("operation");
        }

        internal string Text(string name, string fallback = "") { return Program.Text(Arguments, name, fallback); }

        internal int Number(string name, int fallback = 0)
        {
            object value;
            if (!Arguments.TryGetValue(name, out value)) return fallback;
            if (!(value is int) || (int)value < 0) throw new FileRequestException("数值参数无效");
            return (int)value;
        }

        internal void CheckExpiry()
        {
            if (DateTimeOffset.UtcNow >= expires) throw new FileRequestException("本机文件任务已过期");
        }

        internal void CheckAccess()
        {
            CheckExpiry();
            var current = Program.Load(Scope);
            foreach (var key in new[] { "root", "destination_root" })
            {
                var id = Text(key);
                if (id.Length == 0) continue;
                var original = Roots.FirstOrDefault(item => item.Id == id);
                var live = current.FirstOrDefault(item => item.Id == id);
                if (original == null || live == null || original.Path != live.Path ||
                    original.Write != live.Write || original.Delete != live.Delete)
                    throw new FileRequestException("目录授权已变更，请重新发送任务");
            }
        }

        internal void Confirm(string action, string relative)
        {
            CheckExpiry();
            if (MessageBox.Show(action + "\n" + relative, "确认本机文件操作", MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2, MessageBoxOptions.DefaultDesktopOnly) != DialogResult.Yes)
                throw new FileRequestException("用户取消了本机文件操作");
            CheckAccess();
        }
    }
}
