using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace TeamAgent.LocalFiles
{
    internal static class SettingsWindow
    {
        internal static void ShowFor(string scope, string origin, string[] account)
        {
            using (var mutex = new Mutex(false, @"Local\TeamAgentLocalFilesSettings-" + scope))
            {
                var acquired = false;
                try
                {
                    try { acquired = mutex.WaitOne(0); }
                    catch (AbandonedMutexException) { acquired = true; }
                    if (acquired) ShowForm(scope, origin, account);
                }
                finally { if (acquired) mutex.ReleaseMutex(); }
            }
        }

        private static void ShowForm(string scope, string origin, string[] account)
        {
            var roots = Program.Load(scope);
            using (var form = new Form { Text = "本地文件连接器 · 授权目录", Width = 820, Height = 420,
                StartPosition = FormStartPosition.CenterScreen, MinimizeBox = false })
            using (var list = new ListView { View = View.Details, MultiSelect = false, FullRowSelect = true, Dock = DockStyle.Fill })
            using (var actions = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 44, Padding = new Padding(8) })
            using (var heading = new Label { Text = origin + "    " + account[0] + " / " + account[1] +
                "\n仅此工作台账号可以使用以下目录。目录始终有读权限，写入和删除可独立开启。",
                Dock = DockStyle.Top, Height = 54, Padding = new Padding(8) })
            {
                list.Columns.Add("别名", 150);
                list.Columns.Add("本机目录", 430);
                list.Columns.Add("权限", 145);
                System.Action refresh = () => {
                    list.Items.Clear();
                    foreach (var root in roots)
                        list.Items.Add(new ListViewItem(new[] { root.Alias, root.Path,
                            "读取" + (root.Write ? "、写入" : "") + (root.Delete ? "、删除" : "") }) { Tag = root });
                };

                var add = new Button { Text = "添加目录", AutoSize = true };
                add.Click += (sender, args) => {
                    using (var picker = new FolderBrowserDialog { Description = "选择要开放给智能体的本机目录", ShowNewFolderButton = true })
                    {
                        if (picker.ShowDialog(form) != DialogResult.OK) return;
                        try
                        {
                            if (roots.Count >= 32) throw new FileRequestException("最多授权 32 个目录");
                            var path = Files.ValidateRoot(picker.SelectedPath);
                            if (roots.Any(x => String.Equals(x.Path, path, StringComparison.OrdinalIgnoreCase) ||
                                path.StartsWith(x.Path + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                                x.Path.StartsWith(path + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
                                throw new FileRequestException("请选择与现有授权目录不重叠的目录");
                            var root = new Root { Id = Guid.NewGuid().ToString(), Path = path, Alias = Path.GetFileName(path) };
                            if (Edit(form, root)) { roots.Add(root); Program.Save(scope, roots); refresh(); }
                        }
                        catch (Exception error)
                        {
                            MessageBox.Show(form, error is FileRequestException ? error.Message : "无法保存目录授权", "无法添加目录");
                        }
                    }
                };
                var edit = new Button { Text = "编辑权限", AutoSize = true };
                edit.Click += (sender, args) => {
                    if (list.SelectedItems.Count != 1) return;
                    if (Edit(form, (Root)list.SelectedItems[0].Tag)) { Program.Save(scope, roots); refresh(); }
                };
                var remove = new Button { Text = "撤销授权", AutoSize = true };
                remove.Click += (sender, args) => {
                    if (list.SelectedItems.Count != 1) return;
                    roots.Remove((Root)list.SelectedItems[0].Tag);
                    Program.Save(scope, roots);
                    refresh();
                };
                actions.Controls.AddRange(new Control[] { add, edit, remove });
                form.Controls.Add(list);
                form.Controls.Add(actions);
                form.Controls.Add(heading);
                refresh();
                form.ShowDialog();
            }
        }

        private static bool Edit(IWin32Window parent, Root root)
        {
            using (var form = new Form { Text = "目录权限", Width = 370, Height = 210,
                StartPosition = FormStartPosition.CenterParent, FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false, MinimizeBox = false })
            using (var body = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(10),
                FlowDirection = FlowDirection.TopDown, WrapContents = false })
            {
                var alias = new TextBox { Text = root.Alias, Width = 310, MaxLength = 60 };
                var write = new CheckBox { Text = "允许创建和写入", Checked = root.Write, AutoSize = true };
                var delete = new CheckBox { Text = "允许移动和移入可恢复区", Checked = root.Delete, AutoSize = true };
                var save = new Button { Text = "保存", DialogResult = DialogResult.OK };
                body.Controls.AddRange(new Control[] { new Label { Text = "目录别名", AutoSize = true }, alias, write, delete, save });
                form.Controls.Add(body);
                form.AcceptButton = save;
                if (form.ShowDialog(parent) != DialogResult.OK || String.IsNullOrWhiteSpace(alias.Text)) return false;
                root.Alias = alias.Text.Trim();
                root.Write = write.Checked;
                root.Delete = delete.Checked;
                return true;
            }
        }
    }
}
