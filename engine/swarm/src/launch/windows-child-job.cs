using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class WindowsChildJob
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint JobObjectExtendedLimitInformation = 9;
    private const uint JobObjectBasicAccountingInformation = 1;
    private const uint WAIT_OBJECT_0 = 0;
    private const uint WAIT_TIMEOUT = 258;
    private const uint INFINITE = 0xffffffff;
    private const uint GENERIC_READ = 0x80000000;
    private const uint FILE_SHARE_READ = 0x00000001;
    private const uint FILE_SHARE_WRITE = 0x00000002;
    private const uint OPEN_EXISTING = 3;
    private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

    private sealed class Descriptor
    {
        public string command = "";
        public string[] arguments = new string[0];
        public string proofFile = "";
        public string proofToken = "";
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        [MarshalAs(UnmanagedType.Bool)] public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public ushort wShowWindow;
        public ushort cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, uint infoClass, IntPtr info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, uint infoClass, IntPtr info, uint length, IntPtr returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref STARTUPINFO startupInfo,
        out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateFile(
        string fileName,
        uint desiredAccess,
        uint shareMode,
        ref SECURITY_ATTRIBUTES securityAttributes,
        uint creationDisposition,
        uint flagsAndAttributes,
        IntPtr templateFile);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int standardHandle);

    private static Exception Win32(string operation)
    {
        return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), operation);
    }

    private static string QuoteArgument(string value)
    {
        if (value.Length != 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
        StringBuilder result = new StringBuilder();
        result.Append('"');
        int backslashes = 0;
        foreach (char current in value)
        {
            if (current == '\\')
            {
                backslashes++;
                continue;
            }
            if (current == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }
            result.Append('\\', backslashes);
            backslashes = 0;
            result.Append(current);
        }
        result.Append('\\', backslashes * 2);
        result.Append('"');
        return result.ToString();
    }

    private static string BuildCommandLine(Descriptor descriptor)
    {
        StringBuilder commandLine = new StringBuilder(QuoteArgument(descriptor.command));
        foreach (string argument in descriptor.arguments ?? new string[0])
        {
            commandLine.Append(' ');
            commandLine.Append(QuoteArgument(argument ?? ""));
        }
        return commandLine.ToString();
    }

    private static uint GetActiveProcesses(IntPtr job)
    {
        int size = Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, buffer, (uint)size, IntPtr.Zero))
                throw Win32("QueryInformationJobObject failed");
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info =
                (JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)Marshal.PtrToStructure(buffer, typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
            return info.ActiveProcesses;
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static void WaitForEmptyJob(IntPtr job)
    {
        while (GetActiveProcesses(job) != 0) Thread.Sleep(20);
    }

    private static void WriteProof(Descriptor descriptor)
    {
        JavaScriptSerializer serializer = new JavaScriptSerializer();
        string json = serializer.Serialize(new
        {
            version = 1,
            token = descriptor.proofToken,
            helperPid = System.Diagnostics.Process.GetCurrentProcess().Id
        });
        string temporary = descriptor.proofFile + ".tmp." + Guid.NewGuid().ToString("N");
        File.WriteAllText(temporary, json, new UTF8Encoding(false));
        File.Move(temporary, descriptor.proofFile);
    }

    private static int Run(string descriptorPath, string cancelFile)
    {
        Descriptor descriptor = new JavaScriptSerializer().Deserialize<Descriptor>(File.ReadAllText(descriptorPath));
        if (String.IsNullOrEmpty(descriptor.command) || String.IsNullOrEmpty(descriptor.proofFile) || String.IsNullOrEmpty(descriptor.proofToken))
            throw new InvalidDataException("The launch descriptor is incomplete.");

        IntPtr job = IntPtr.Zero;
        IntPtr nullInput = IntPtr.Zero;
        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        bool assigned = false;
        bool jobConfigured = false;
        try
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw Win32("CreateJobObject failed");

            JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int limitSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr limitBuffer = Marshal.AllocHGlobal(limitSize);
            try
            {
                Marshal.StructureToPtr(limits, limitBuffer, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitBuffer, (uint)limitSize))
                    throw Win32("SetInformationJobObject failed");
            }
            finally
            {
                Marshal.FreeHGlobal(limitBuffer);
            }

            jobConfigured = true;
            IntPtr inheritedInput = GetStdHandle(-10);
            if (inheritedInput == IntPtr.Zero || inheritedInput == INVALID_HANDLE_VALUE)
            {
                SECURITY_ATTRIBUTES security = new SECURITY_ATTRIBUTES();
                security.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
                security.bInheritHandle = true;
                nullInput = CreateFile("NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, ref security, OPEN_EXISTING, 0, IntPtr.Zero);
                if (nullInput == INVALID_HANDLE_VALUE) throw Win32("Opening NUL for child stdin failed");
                inheritedInput = nullInput;
            }

            STARTUPINFO startup = new STARTUPINFO();
            startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            startup.dwFlags = STARTF_USESTDHANDLES;
            startup.hStdInput = inheritedInput;
            startup.hStdOutput = GetStdHandle(-11);
            startup.hStdError = GetStdHandle(-12);
            StringBuilder commandLine = new StringBuilder(BuildCommandLine(descriptor));
            if (!CreateProcess(descriptor.command, commandLine, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW,
                    IntPtr.Zero, null, ref startup, out process))
                throw Win32("CreateProcessW failed");
            if (!AssignProcessToJobObject(job, process.hProcess)) throw Win32("AssignProcessToJobObject failed");
            assigned = true;
            if (ResumeThread(process.hThread) == 0xffffffff) throw Win32("ResumeThread failed");

            bool cancelled = false;
            while (WaitForSingleObject(process.hProcess, 50) == WAIT_TIMEOUT)
            {
                if (!cancelled && File.Exists(cancelFile))
                {
                    cancelled = true;
                    if (!TerminateJobObject(job, 1)) throw Win32("TerminateJobObject failed");
                }
            }
            uint leaderExitCode;
            if (!GetExitCodeProcess(process.hProcess, out leaderExitCode)) throw Win32("GetExitCodeProcess failed");
            if (GetActiveProcesses(job) != 0 && !TerminateJobObject(job, 1)) throw Win32("Terminating remaining job processes failed");
            WaitForEmptyJob(job);
            WriteProof(descriptor);
            return unchecked((int)leaderExitCode);
        }
        catch
        {
            // Preserve the original error. Recovery proof is optional and is emitted
            // only if every cleanup operation succeeds and the job is verified empty.
            try
            {
                if (process.hProcess != IntPtr.Zero)
                {
                    if (assigned)
                    {
                        if (GetActiveProcesses(job) != 0 && !TerminateJobObject(job, 1)) throw Win32("TerminateJobObject failed during cleanup");
                    }
                    else if (!TerminateProcess(process.hProcess, 1))
                        throw Win32("TerminateProcess failed during cleanup");
                    if (WaitForSingleObject(process.hProcess, INFINITE) != WAIT_OBJECT_0)
                        throw Win32("Wait for child failed during cleanup");
                }
                if (jobConfigured)
                {
                    WaitForEmptyJob(job);
                    if (!File.Exists(descriptor.proofFile)) WriteProof(descriptor);
                }
            }
            catch { /* no receipt on uncertain cleanup */ }
            throw;
        }
        finally
        {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (nullInput != IntPtr.Zero && nullInput != INVALID_HANDLE_VALUE) CloseHandle(nullInput);
            if (job != IntPtr.Zero) CloseHandle(job);
            try { File.Delete(descriptorPath); } catch { }
            try { File.Delete(cancelFile); } catch { }
        }
    }

    public static int Main(string[] args)
    {
        if (args.Length != 2)
        {
            Console.Error.WriteLine("usage: windows-child-job <descriptor.json> <cancel-file>");
            return 2;
        }
        try
        {
            return Run(args[0], args[1]);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.ToString());
            return 1;
        }
    }
}
