using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using MigrationAgent.Core;

namespace MigrationAgent.Ui
{
    /// <summary>The window the end user sees during the migration. Read-only view of ui\status.json.</summary>
    internal sealed class ProgressForm : Form
    {
        private readonly Timer _timer = new Timer { Interval = 1000 };
        private readonly Panel _header = new Panel { Dock = DockStyle.Top, Height = 92 };
        private readonly Label _brand = new Label { AutoSize = false, ForeColor = Color.White, Font = new Font("Segoe UI", 9f), Location = new Point(24, 16), Size = new Size(500, 20) };
        private readonly Label _headline = new Label { AutoSize = false, ForeColor = Color.White, Font = new Font("Segoe UI Semibold", 15f), Location = new Point(22, 38), Size = new Size(520, 34) };
        private readonly Label _message = new Label { AutoSize = false, Font = new Font("Segoe UI", 10f), ForeColor = Color.FromArgb(51, 65, 85), Location = new Point(24, 106), Size = new Size(512, 44) };
        private readonly StepsPanel _steps = new StepsPanel { Location = new Point(24, 156), Size = new Size(512, 330) };
        private readonly Label _notices = new Label { AutoSize = false, Font = new Font("Segoe UI", 8.5f), ForeColor = Color.FromArgb(100, 116, 139), Location = new Point(24, 492), Size = new Size(512, 76) };
        private readonly Label _support = new Label { AutoSize = false, Font = new Font("Segoe UI", 8.5f), ForeColor = Color.FromArgb(100, 116, 139), Location = new Point(24, 574), Size = new Size(330, 36) };
        private readonly Button _action = new Button { Location = new Point(386, 572), Size = new Size(150, 34), FlatStyle = FlatStyle.Flat, Font = new Font("Segoe UI Semibold", 9.5f), Visible = false };
        private UiStatus _last;
        private bool _allowClose;

        public ProgressForm()
        {
            Text = "Moving to your work account";
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(560, 624);
            BackColor = Color.White;
            TopMost = true;
            ShowInTaskbar = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            _header.Controls.Add(_brand);
            _header.Controls.Add(_headline);
            Controls.AddRange(new Control[] { _header, _message, _steps, _notices, _support, _action });
            _action.FlatAppearance.BorderSize = 0;
            _action.ForeColor = Color.White;
            _action.Click += OnAction;
            _timer.Tick += (s, e) => Refresh(UiStatus.Read());
            Load += (s, e) => { Refresh(UiStatus.Read()); _timer.Start(); };
            FormClosing += (s, e) =>
            {
                if (!_allowClose && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    WindowState = FormWindowState.Minimized;
                }
            };
        }

        private void Refresh(UiStatus s)
        {
            if (s == null) { if (_last != null) { _allowClose = true; Close(); } return; }
            _last = s;
            var color = ParseColor(s.BrandColor);
            _header.BackColor = color;
            _brand.Text = s.BrandName;
            _support.Text = s.SupportText;
            _steps.Steps = s.Steps;
            _steps.Accent = color;
            _steps.Invalidate();
            _action.BackColor = color;
            _notices.Text = string.Join(Environment.NewLine, s.Notices.Select(n => "•  " + n));

            switch (s.Phase)
            {
                case "countdown":
                    var left = (s.CountdownEndsUtc ?? DateTime.UtcNow) - DateTime.UtcNow;
                    if (left < TimeSpan.Zero) left = TimeSpan.Zero;
                    _headline.Text = $"Your computer is being moved in {(int)left.TotalMinutes}:{left.Seconds:00}";
                    _message.Text = "Please save your work and close your apps. Your files are safe and will still be here afterwards.";
                    ShowAction("Start now");
                    break;
                case "signout":
                    _headline.Text = "Restarting shortly";
                    _message.Text = s.Message;
                    _action.Visible = false;
                    break;
                case "done":
                    _headline.Text = "All done!";
                    _message.Text = string.IsNullOrWhiteSpace(s.CompletionMessage) ? "Your computer is now set up with your work account." : s.CompletionMessage;
                    ShowAction("Close");
                    _allowClose = true;
                    TopMost = false;
                    break;
                case "failed":
                    _headline.Text = "The move was stopped safely";
                    _message.Text = s.Message;
                    ShowAction("Close");
                    _allowClose = true;
                    TopMost = false;
                    break;
                case "post_logon":
                    _headline.Text = "Finishing setting up your account";
                    _message.Text = string.IsNullOrEmpty(s.Message) ? "Bringing over your bookmarks, drives and printers." : s.Message;
                    _action.Visible = false;
                    break;
                case "waiting_logon":
                    _headline.Text = "Sign in with your work account";
                    _message.Text = "Sign in with your work email address and password to finish.";
                    _action.Visible = false;
                    break;
                default:
                    _headline.Text = "Moving you to your work account";
                    _message.Text = (string.IsNullOrEmpty(s.Message) ? "Working…" : s.Message) + Environment.NewLine + "Please don't turn off your computer.";
                    _action.Visible = false;
                    break;
            }
        }

        private void ShowAction(string text)
        {
            _action.Text = text;
            _action.Visible = true;
        }

        private void OnAction(object sender, EventArgs e)
        {
            if (_last?.Phase == "countdown")
            {
                try { File.WriteAllText(Path.Combine(Paths.InboxDir, "start-now.flag"), DateTime.UtcNow.ToString("o")); } catch { }
                _action.Visible = false;
                return;
            }
            _allowClose = true;
            Close();
        }

        private static Color ParseColor(string hex)
        {
            try { return ColorTranslator.FromHtml(hex); } catch { return Color.FromArgb(37, 99, 235); }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var p = new Pen(Color.FromArgb(226, 232, 240))) e.Graphics.DrawLine(p, 24, 488, 536, 488);
        }
    }

    internal sealed class StepsPanel : Panel
    {
        public System.Collections.Generic.List<UiStep> Steps { get; set; } = new System.Collections.Generic.List<UiStep>();
        public Color Accent { get; set; } = Color.FromArgb(37, 99, 235);
        private int _spin;
        private readonly Timer _t = new Timer { Interval = 120 };

        public StepsPanel()
        {
            DoubleBuffered = true;
            _t.Tick += (s, e) => { _spin = (_spin + 30) % 360; Invalidate(); };
            _t.Start();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            var rowH = Math.Max(22, Math.Min(26, Height / Math.Max(1, Steps.Count)));
            var y = 0;
            using (var normal = new Font("Segoe UI", 9.5f))
            using (var bold = new Font("Segoe UI Semibold", 9.5f))
            using (var small = new Font("Segoe UI", 8f))
            {
                foreach (var s in Steps)
                {
                    var r = new Rectangle(2, y + 4, 14, 14);
                    switch (s.Status)
                    {
                        case "succeeded":
                        case "warning":
                            using (var b = new SolidBrush(s.Status == "warning" ? Color.FromArgb(245, 158, 11) : Color.FromArgb(16, 185, 129))) g.FillEllipse(b, r);
                            using (var p = new Pen(Color.White, 2f)) g.DrawLines(p, new[] { new Point(r.X + 3, r.Y + 7), new Point(r.X + 6, r.Y + 10), new Point(r.X + 11, r.Y + 4) });
                            break;
                        case "failed":
                            using (var b = new SolidBrush(Color.FromArgb(220, 38, 38))) g.FillEllipse(b, r);
                            using (var p = new Pen(Color.White, 2f)) { g.DrawLine(p, r.X + 4, r.Y + 4, r.X + 10, r.Y + 10); g.DrawLine(p, r.X + 10, r.Y + 4, r.X + 4, r.Y + 10); }
                            break;
                        case "running":
                            using (var p = new Pen(Color.FromArgb(226, 232, 240), 2.5f)) g.DrawEllipse(p, r);
                            using (var p = new Pen(Accent, 2.5f)) g.DrawArc(p, r, _spin, 100);
                            break;
                        case "skipped":
                            using (var p = new Pen(Color.FromArgb(203, 213, 225), 2f)) { g.DrawEllipse(p, r); g.DrawLine(p, r.X + 4, r.Y + 7, r.X + 10, r.Y + 7); }
                            break;
                        default:
                            using (var p = new Pen(Color.FromArgb(203, 213, 225), 2f)) g.DrawEllipse(p, r);
                            break;
                    }
                    var color = s.Status == "pending" || s.Status == "skipped" ? Color.FromArgb(148, 163, 184) : s.Status == "failed" ? Color.FromArgb(185, 28, 28) : Color.FromArgb(15, 23, 42);
                    TextRenderer.DrawText(g, s.Name, s.Status == "running" ? bold : normal, new Point(24, y + 2), color);
                    if (s.Status == "failed" && !string.IsNullOrEmpty(s.Message))
                        TextRenderer.DrawText(g, s.Message, small, new Rectangle(24 + 230, y + 4, Width - 260, rowH), Color.FromArgb(185, 28, 28), TextFormatFlags.EndEllipsis);
                    y += rowH;
                }
            }
        }
    }
}
