using System;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;
using MigrationAgent.Core;

namespace MigrationAgent
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            var mode = args.Length > 0 ? args[0].ToLowerInvariant() : "service";
            try
            {
                switch (mode)
                {
                    case "service":
                        ServiceBase.Run(new AgentService());
                        return 0;
                    case "console": // troubleshooting: run the agent loop in a console window (as SYSTEM, e.g. via psexec -s)
                    {
                        Log.ConsoleEcho = true;
                        var cts = new CancellationTokenSource();
                        Console.CancelKeyPress += (s, e) => { e.Cancel = true; cts.Cancel(); };
                        Agent.Run(cts.Token);
                        return 0;
                    }
                    case "install":
                        Log.ConsoleEcho = true;
                        return Installer.Install();
                    case "apply-update":
                        return Updater.Apply(args[1], args[2]);
                    case "self-uninstall":
                        return Uninstaller.Run();
                    case "ui":
                        Application.EnableVisualStyles();
                        Application.SetCompatibleTextRenderingDefault(false);
                        Application.Run(new Ui.ProgressForm());
                        return 0;
                    case "postlogon":
                        Application.EnableVisualStyles();
                        Application.SetCompatibleTextRenderingDefault(false);
                        return Ui.PostLogon.Run(args[1]);
                    case "version":
                        Console.WriteLine(Paths.Version);
                        return 0;
                    default:
                        Console.Error.WriteLine("Usage: MigrationAgent.exe [service|install|console|version]");
                        return 2;
                }
            }
            catch (Exception e)
            {
                Log.Error($"Fatal error in mode '{mode}'", e);
                return 1;
            }
        }
    }

    internal sealed class AgentService : ServiceBase
    {
        private CancellationTokenSource _cts;
        private Thread _thread;

        public AgentService()
        {
            ServiceName = Paths.ServiceName;
            CanStop = true;
            CanShutdown = true;
            AutoLog = true;
        }

        protected override void OnStart(string[] args)
        {
            _cts = new CancellationTokenSource();
            _thread = new Thread(() =>
            {
                while (!_cts.IsCancellationRequested)
                {
                    try { Agent.Run(_cts.Token); return; }
                    catch (Exception e)
                    {
                        Log.Error("Agent loop crashed - restarting in 30s", e);
                        _cts.Token.WaitHandle.WaitOne(TimeSpan.FromSeconds(30));
                    }
                }
            }) { IsBackground = true, Name = "agent-main" };
            _thread.Start();
        }

        protected override void OnStop()
        {
            _cts?.Cancel();
            _thread?.Join(TimeSpan.FromSeconds(20));
        }

        protected override void OnShutdown() => OnStop();
    }
}
