using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class WindowsSubagentJob
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint JobObjectExtendedLimitInformation = 9;
    private const uint JobObjectBasicAccountingInformation = 1;
    private const uint WAIT_OBJECT_0 = 0;
    private const uint WAIT_TIMEOUT = 258;
    private const uint INFINITE = 0xffffffff;
    private const uint GENERIC_READ = 0x80000000;
    private const uint FILE_SHARE_READ = 1;
    private const uint FILE_SHARE_WRITE = 2;
    private const uint OPEN_EXISTING = 3;
    private const uint JOB_OBJECT_QUERY = 0x0004;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const int ERROR_FILE_NOT_FOUND = 2;
    private const int PROC_THREAD_ATTRIBUTE_JOB_LIST = 0x0002000D;
    private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);
    private const string JOB_PREFIX = "Global\\PiSubagentJob-v2-";

    private sealed class Descriptor
    {
        public string command = "";
        public string[] arguments = new string[0];
        public string proofFile = "";
        public string proofToken = "";
        public string jobName = "";
        public int ownerPid = 0;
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
        public uint dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public ushort wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public uint dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, uint infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, uint infoClass, IntPtr info, uint length, IntPtr returnLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string applicationName, StringBuilder commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory,
        ref STARTUPINFOEX startupInfo, out PROCESS_INFORMATION processInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateFile(string fileName, uint desiredAccess, uint shareMode,
        ref SECURITY_ATTRIBUTES securityAttributes, uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int standardHandle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value,
        IntPtr size, IntPtr previousValue, IntPtr returnSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int processId);

    [DllImport("kernel32.dll")]
    private static extern void SetLastError(uint error);
    private static Exception Win32(string operation) { return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), operation); }

    private static bool IsJobName(string name, string token)
    {
        Guid parsed;
        return !String.IsNullOrEmpty(token) && Guid.TryParseExact(token, "D", out parsed) &&
            String.Equals(token, parsed.ToString("D"), StringComparison.OrdinalIgnoreCase) &&
            String.Equals(name, JOB_PREFIX + token, StringComparison.Ordinal);
    }

    private static bool IsProbeName(string name)
    {
        if (name == null || !name.StartsWith(JOB_PREFIX, StringComparison.Ordinal)) return false;
        string token = name.Substring(JOB_PREFIX.Length);
        Guid parsed;
        return Guid.TryParseExact(token, "D", out parsed) && String.Equals(token, parsed.ToString("D"), StringComparison.OrdinalIgnoreCase);
    }

    private static string QuoteArgument(string value)
    {
        if (value.Length != 0 && value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
        StringBuilder result = new StringBuilder();
        result.Append('"');
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { result.Append('\\', slashes * 2 + 1); result.Append('"'); slashes = 0; continue; }
            result.Append('\\', slashes); slashes = 0; result.Append(c);
        }
        result.Append('\\', slashes * 2); result.Append('"');
        return result.ToString();
    }

    private static string BuildCommandLine(Descriptor d)
    {
        StringBuilder line = new StringBuilder(QuoteArgument(d.command));
        foreach (string arg in d.arguments ?? new string[0]) { line.Append(' '); line.Append(QuoteArgument(arg ?? "")); }
        return line.ToString();
    }

    private static uint GetActiveProcesses(IntPtr job)
    {
        int size = Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, buffer, (uint)size, IntPtr.Zero))
                throw Win32("QueryInformationJobObject failed");
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info = (JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)Marshal.PtrToStructure(buffer, typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
            return info.ActiveProcesses;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    private static void WaitForEmptyJob(IntPtr job) { while (GetActiveProcesses(job) != 0) Thread.Sleep(20); }

    private static void WriteProof(Descriptor d)
    {
        string json = new JavaScriptSerializer().Serialize(new { version = 1, token = d.proofToken, helperPid = System.Diagnostics.Process.GetCurrentProcess().Id });
        string temporary = d.proofFile + ".tmp." + Guid.NewGuid().ToString("N");
        File.WriteAllText(temporary, json, new UTF8Encoding(false));
        File.Move(temporary, d.proofFile);
    }

    private static int Probe(string name)
    {
        if (!IsProbeName(name)) { Console.WriteLine("{\"state\":\"unknown\"}"); return 0; }
        IntPtr job = OpenJobObject(JOB_OBJECT_QUERY, false, name);
        if (job == IntPtr.Zero)
        {
            int error = Marshal.GetLastWin32Error();
            Console.WriteLine(error == ERROR_FILE_NOT_FOUND ? "{\"state\":\"absent\"}" : "{\"state\":\"unknown\"}");
            return 0;
        }
        try
        {
            try { Console.WriteLine(GetActiveProcesses(job) == 0 ? "{\"state\":\"empty\"}" : "{\"state\":\"active\"}"); }
            catch { Console.WriteLine("{\"state\":\"unknown\"}"); }
        }
        finally { CloseHandle(job); }
        return 0;
    }

    private static int Run(string descriptorPath, string cancelFile)
    {
        Descriptor d = new JavaScriptSerializer().Deserialize<Descriptor>(File.ReadAllText(descriptorPath));
        if (d == null || String.IsNullOrEmpty(d.command) || String.IsNullOrEmpty(d.proofFile) || !IsJobName(d.jobName, d.proofToken))
            throw new InvalidDataException("The launch descriptor is incomplete or invalid.");

        IntPtr job = IntPtr.Zero, nullInput = IntPtr.Zero, owner = IntPtr.Zero;
        IntPtr attributeList = IntPtr.Zero, attributeBuffer = IntPtr.Zero;
        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        bool jobConfigured = false, attributeListInitialized = false;
        try
        {
            SetLastError(0);
            job = CreateJobObject(IntPtr.Zero, d.jobName);
            int createJobError = Marshal.GetLastWin32Error();
            if (job == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(createJobError, "CreateJobObject failed");
            if (createJobError == 183) throw new InvalidOperationException("Named job already exists.");
            if (d.ownerPid > 0)
            {
                owner = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | 0x00100000, false, d.ownerPid);
                if (owner == IntPtr.Zero)
                {
                    WaitForEmptyJob(job);
                    WriteProof(d);
                    return 1;
                }
            }
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int limitSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr limitBuffer = Marshal.AllocHGlobal(limitSize);
            try
            {
                Marshal.StructureToPtr(limits, limitBuffer, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitBuffer, (uint)limitSize)) throw Win32("SetInformationJobObject failed");
            }
            finally { Marshal.FreeHGlobal(limitBuffer); }
            jobConfigured = true;

            IntPtr input = GetStdHandle(-10);
            if (input == IntPtr.Zero || input == INVALID_HANDLE_VALUE)
            {
                SECURITY_ATTRIBUTES security = new SECURITY_ATTRIBUTES(); security.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)); security.bInheritHandle = true;
                nullInput = CreateFile("NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, ref security, OPEN_EXISTING, 0, IntPtr.Zero);
                if (nullInput == INVALID_HANDLE_VALUE) throw Win32("Opening NUL for child stdin failed");
                input = nullInput;
            }
            STARTUPINFOEX startup = new STARTUPINFOEX();
            startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = input; startup.StartupInfo.hStdOutput = GetStdHandle(-11); startup.StartupInfo.hStdError = GetStdHandle(-12);
            IntPtr required = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref required);
            if (required == IntPtr.Zero) throw Win32("Sizing process attribute list failed");
            attributeList = Marshal.AllocHGlobal(required);
            if (!InitializeProcThreadAttributeList(attributeList, 1, 0, ref required)) throw Win32("InitializeProcThreadAttributeList failed");
            attributeListInitialized = true;
            startup.lpAttributeList = attributeList;
            attributeBuffer = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(attributeBuffer, job);
            if (!UpdateProcThreadAttribute(attributeList, 0, new IntPtr(PROC_THREAD_ATTRIBUTE_JOB_LIST), attributeBuffer, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                throw Win32("UpdateProcThreadAttribute JOB_LIST failed");

            StringBuilder commandLine = new StringBuilder(BuildCommandLine(d));
            if (!CreateProcess(d.command, commandLine, IntPtr.Zero, IntPtr.Zero, true,
                CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, IntPtr.Zero, null, ref startup, out process)) throw Win32("CreateProcessW failed");
            if (d.ownerPid > 0 && WaitForSingleObject(owner, 0) != WAIT_TIMEOUT)
            {
                if (!TerminateJobObject(job, 1)) throw Win32("Terminating job after owner exit failed");
                WaitForEmptyJob(job); WriteProof(d); return 1;
            }
            if (ResumeThread(process.hThread) == 0xffffffff) throw Win32("ResumeThread failed");
            bool cancelled = false;
            while (WaitForSingleObject(process.hProcess, 50) == WAIT_TIMEOUT)
            {
                bool ownerExited = d.ownerPid > 0 && WaitForSingleObject(owner, 0) != WAIT_TIMEOUT;
                if (!cancelled && (File.Exists(cancelFile) || ownerExited))
                {
                    cancelled = true;
                    if (!TerminateJobObject(job, 1)) throw Win32("TerminateJobObject failed");
                }
            }
            uint exitCode;
            if (!GetExitCodeProcess(process.hProcess, out exitCode)) throw Win32("GetExitCodeProcess failed");
            if (GetActiveProcesses(job) != 0 && !TerminateJobObject(job, 1)) throw Win32("Terminating remaining job processes failed");
            WaitForEmptyJob(job); WriteProof(d); return unchecked((int)exitCode);
        }
        catch
        {
            try
            {
                if (jobConfigured)
                {
                    if (GetActiveProcesses(job) != 0 && !TerminateJobObject(job, 1)) throw Win32("Exception cleanup failed to terminate owned job");
                    if (process.hProcess != IntPtr.Zero) WaitForSingleObject(process.hProcess, INFINITE);
                    WaitForEmptyJob(job);
                    if (!File.Exists(d.proofFile)) WriteProof(d);
                }
            }
            catch { }
            throw;
        }
        finally
        {
            if (attributeList != IntPtr.Zero) { if (attributeListInitialized) DeleteProcThreadAttributeList(attributeList); Marshal.FreeHGlobal(attributeList); }
            if (attributeBuffer != IntPtr.Zero) Marshal.FreeHGlobal(attributeBuffer);
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (nullInput != IntPtr.Zero && nullInput != INVALID_HANDLE_VALUE) CloseHandle(nullInput);
            if (owner != IntPtr.Zero) CloseHandle(owner);
            if (job != IntPtr.Zero) CloseHandle(job);
            try { File.Delete(descriptorPath); } catch { }
            try { File.Delete(cancelFile); } catch { }
        }
    }

    public static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--probe-job") return Probe(args[1]);
        if (args.Length != 2) { Console.Error.WriteLine("usage: windows-subagent-job <descriptor.json> <cancel-file>"); return 2; }
        try { return Run(args[0], args[1]); }
        catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 1; }
    }
}
