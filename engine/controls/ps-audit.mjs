import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

// Supplement for trusted local data only. This never evaluates the proposed program.
// The caller still owns file binding, process isolation, time and memory limits.
const parser = String.raw`
$ErrorActionPreference='Stop'
function Deny([string] $reason){ [Console]::Out.Write($reason); exit 0 }
[Console]::InputEncoding=[Text.Encoding]::UTF8
$source=[Console]::In.ReadToEnd()
$tokens=$null; $errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count -or $ast.ScriptRequirements){ Deny 'syntax' }
$cmds=@{
  'ConvertFrom-Json'='InputObject AsHashtable Depth NoEnumerate'
  'ConvertTo-Json'='InputObject Compress Depth AsArray'
  'Measure-Object'='Property Maximum Minimum Average Sum'
  'Select-Object'='Property ExpandProperty First Last Skip Unique'
  'Sort-Object'='Property Descending Unique'
  'Group-Object'='Property NoElement'
  'Where-Object'='gt ge lt le eq ne'
  'ForEach-Object'=''
  'Write-Output'='InputObject NoEnumerate'
  'Out-Null'=''
}
$methods=@{
  'io.file'='ReadAllText ReadAllBytes ReadAllLines'
  'regex'='Escape Matches Match Split new'
  'text.regularexpressions.regex'='Escape Matches Match Split new'
  'math'='Round Min Max Abs Floor Ceiling'
  'array'='IndexOf'
  'string'='Equals Join IsNullOrEmpty IsNullOrWhiteSpace'
  'bitconverter'='ToString'
  'convert'='ToHexString ToBase64String'
  'console'='WriteLine'
  'linq.enumerable'='Max Min Sum'
  'security.cryptography.sha256'='HashData Create'
  'text.utf8encoding'='new'
  'text.json.jsondocument'='Parse'
  'text.json.jsonserializer'='Serialize'
  'collections.generic.list[int]'='new'
  'collections.generic.list[object]'='new'
}
$fields=@{
  'text.encoding'='UTF8'
  'environment'='NewLine'
  'stringcomparison'='OrdinalIgnoreCase Ordinal'
  'text.regularexpressions.regexoptions'='IgnoreCase CultureInvariant Multiline Singleline None'
}
$types='array string int long double decimal float int[] string[] byte[] bool hashtable ordered pscustomobject management.automation.pscustomobject text.json.jsonserializeroptions' -split ' '
$props='Count Length Keys Values Sum Minimum Maximum Average Value Name Group Groups Success Index Matches PSObject Properties RootElement FullName' -split ' '
$data=@{}
$instance='ContainsKey Contains IndexOf StartsWith EndsWith Substring Trim Split Replace ToUpperInvariant ToLowerInvariant ToString Matches Match GetBytes GetString ComputeHash EnumerateArray GetInt32 GetProperty GetType Add ToArray' -split ' '
$plain='ScriptBlockAst NamedBlockAst StatementBlockAst PipelineAst CommandExpressionAst ConstantExpressionAst StringConstantExpressionAst ExpandableStringExpressionAst HashtableAst ArrayLiteralAst ArrayExpressionAst IfStatementAst ForStatementAst ForEachStatementAst ParenExpressionAst IndexExpressionAst ConvertExpressionAst ThrowStatementAst' -split ' '
$vars=@{ '_'=1; psitem=1; true=1; false=1; null=1 }
function Kind($x){ if($null -eq $x){return ''}; return $x.GetType().Name }
function IsFile($x){ return ((Kind $x) -eq 'VariableExpressionAst' -and $x.Extent.Text -eq '$env:CTX_FILE') }
# Track data containers, never add document field names to the API allowlist.
# 0 = unknown, 1 = input records (read only), 2 = local map.
function Origin($x){
  while($null -ne $x){
    switch(Kind $x){
      'VariableExpressionAst' {
        $key=$x.VariablePath.UserPath
        if($key -in '_','psitem'){
          while($x -and (Kind $x) -ne 'ScriptBlockExpressionAst'){ $x=$x.Parent }
          if($x -and $x.Parent.Parent.PipelineElements.Count -gt 1){
            $first=$x.Parent.Parent.PipelineElements[0]
            if((Kind $first) -eq 'CommandExpressionAst' -and (Origin $first)){return 1}
            if((Kind $first) -eq 'CommandAst' -and $first.GetCommandName() -eq 'ConvertFrom-Json'){return 1}
          }
          return 0
        }
        return [int]$data[$key]
      }
      'HashtableAst' { return 2 }
      'IndexExpressionAst' { $x=$x.Target }
      'CommandExpressionAst' { $x=$x.Expression }
      'ParenExpressionAst' { $x=$x.Pipeline }
      'ConvertExpressionAst' {
        if($x.Type.TypeName.FullName -notin 'ordered','hashtable','pscustomobject'){return 0}
        $x=$x.Child
      }
      'ArrayExpressionAst' {
        if(!$x.SubExpression.Statements.Count){return 1}
        if($x.SubExpression.Statements.Count -eq 1 -and (Origin $x.SubExpression.Statements[0])){return 1}
        return 0
      }
      'PipelineAst' {
        $parts=$x.PipelineElements
        if($parts.Count -eq 1){ $x=$parts[0]; continue }
        if((Kind $parts[-1]) -eq 'CommandAst' -and $parts[-1].GetCommandName() -eq 'ConvertFrom-Json'){return 1}
        if((Origin $parts[0]) -and !($parts | Select-Object -Skip 1 | Where-Object { $_.GetCommandName() -notin 'Select-Object','Where-Object','Sort-Object' })){return 1}
        return 0
      }
      'CommandAst' { return [int]($x.GetCommandName() -eq 'ConvertFrom-Json') }
      'InvokeMemberExpressionAst' { return [int]($x.Extent.Text -match '^\[(System\.)?Collections\.Generic\.List\[object\]\]::new\(\)$') }
      'MemberExpressionAst' {
        if($x.Static -or !(DataKey $x.Member.Value)){return 0}
        $x=$x.Expression
      }
      default { return 0 }
    }
  }
  return 0
}
function DataKey($key){
  return ($key -match '^[\p{L}_][\p{L}\p{Nd}_]*$' -and $key -notmatch '^(PS|GetType$|Assembly$|Module$|BaseObject$|Members$|Methods$|Properties$|TypeHandle$|DeclaringType$|ReflectedType$|SyncRoot$)')
}
function Target($x){
  $property=$false
  while((Kind $x) -in 'MemberExpressionAst','IndexExpressionAst'){
    if((Kind $x) -eq 'MemberExpressionAst'){
      if($x.Static -or !(DataKey $x.Member.Value)){ Deny 'property-write' }
      $property=$true
      $x=$x.Expression
    }else{ $x=$x.Target }
  }
  if((Kind $x) -ne 'VariableExpressionAst' -or $x.Extent.Text -eq '$env:CTX_FILE'){ Deny 'assignment' }
  if($property -and (Origin $x) -ne 2){ Deny 'property-write' }
}
foreach($n in $ast.FindAll({$true},$true)){
  $kind=Kind $n
  if($plain -contains $kind){
    if($kind -eq 'ForEachStatementAst' -and $n.Flags -ne 0){ Deny 'parallel' }
    continue
  }
  switch($kind){
    'AssignmentStatementAst' {
      Target $n.Left
      if((Kind $n.Left) -eq 'VariableExpressionAst' -and $n.Operator -eq 'Equals'){
        $data[$n.Left.VariablePath.UserPath]=Origin $n.Right
      }
    }
    'VariableExpressionAst' {
      if($n.Splatted){ Deny 'splat' }
      if(IsFile $n){
        if((Kind $n.Parent) -notin 'CommandAst','InvokeMemberExpressionAst'){ Deny 'file-binding' }
        continue
      }
      $v=$n.VariablePath.UserPath
      if($n.Extent.Text -cnotmatch '^\$[A-Za-z_][A-Za-z_0-9]*$' -or $v -match '^(PS(?!Item$)|env$|host$|error$|profile$|executioncontext$|args$|input$|myinvocation$|home$|pwd$|shellid$|ofs$|outputencoding$|.*preference$)'){ Deny 'variable' }
      $p=$n.Parent
      if((Kind $p) -eq 'ForEachStatementAst' -and $p.Variable -eq $n){ $data[$v]=[int][bool](Origin $p.Condition) }
      if((((Kind $p) -eq 'AssignmentStatementAst') -and $p.Left -eq $n -and $p.Operator -eq 'Equals') -or ((Kind $p) -eq 'ForEachStatementAst' -and $p.Variable -eq $n)){ $vars[$v]=1 }
      if(!$vars.ContainsKey($v)){ Deny 'unbound-variable' }
    }
    'CommandAst' {
      $name=$n.GetCommandName(); $el=$n.CommandElements
      if(!$name -or $n.InvocationOperator -ne 'Unknown' -or $el[0].Extent.Text -cne $name -or $n.Redirections.Count){ Deny 'invocation' }
      if($name -eq 'Get-Content'){
        if($n.Parent.PipelineElements[0] -ne $n -or $n.Extent.Text -notmatch '^Get-Content\s+(?:-Raw\s+)?(?:-LiteralPath\s+)?\$env:CTX_FILE(?:\s+-Raw)?\s*$'){ Deny 'file-binding' }
        continue
      }
      if(!$cmds.ContainsKey($name)){ Deny 'command' }
      if($name -eq 'ForEach-Object' -and ($el.Count -ne 2 -or ((Kind $el[1]) -ne 'ScriptBlockExpressionAst' -and $el[1].Extent.Text -ne 'Name'))){ Deny 'pipeline-method' }
      foreach($arg in $el){
        if(IsFile $arg){ Deny 'file-binding' }
        if((Kind $arg) -eq 'CommandParameterAst' -and ($arg.Argument -or $arg.ParameterName -notin ($cmds[$name] -split ' '))){ Deny 'parameter' }
      }
    }
    'CommandParameterAst' { if((Kind $n.Parent) -ne 'CommandAst'){ Deny 'parameter' } }
    'ScriptBlockExpressionAst' {
      if((Kind $n.Parent) -ne 'CommandAst' -or $n.Parent.GetCommandName() -notin 'ForEach-Object','Where-Object'){ Deny 'script-block' }
    }
    'SubExpressionAst' {
      if($n.Find({param($item) $item -is [System.Management.Automation.Language.CommandAst]},$true)){ Deny 'nested-command' }
    }
    {$_ -in 'TypeConstraintAst','TypeExpressionAst'} {
      $type=$n.TypeName.FullName -replace '^System\.',''
      if($kind -eq 'TypeExpressionAst' -and (Kind $n.Parent) -in 'MemberExpressionAst','InvokeMemberExpressionAst' -and $n.Parent.Static){ continue }
      if($type -notin $types){ Deny 'type' }
    }
    {$_ -in 'InvokeMemberExpressionAst','MemberExpressionAst'} {
      if((Kind $n.Member) -ne 'StringConstantExpressionAst' -or $n.Member.Extent.Text -cne $n.Member.Value -or $n.GenericTypeArguments.Count){ Deny 'dynamic-member' }
      $m=$n.Member.Value
      $invoke=$kind -eq 'InvokeMemberExpressionAst'
      if($n.Static){
        if((Kind $n.Expression) -ne 'TypeExpressionAst'){ Deny 'dynamic-type' }
        $type=$n.Expression.TypeName.FullName -replace '^System\.',''
        $map=if($invoke){$methods}else{$fields}
        if(!$map.ContainsKey($type) -or $m -notin ($map[$type] -split ' ')){ Deny 'static-member' }
        if($type -eq 'io.file'){
          if($n.Arguments.Count -ne 1 -or !(IsFile $n.Arguments[0])){ Deny 'file-binding' }
          continue
        }
      }elseif(($invoke -and $m -notin $instance) -or (!$invoke -and $m -notin $props -and (!(DataKey $m) -or !(Origin $n.Expression)))){ Deny 'instance-member' }
      foreach($arg in $n.Arguments){ if(IsFile $arg){ Deny 'file-binding' } }
    }
    'BinaryExpressionAst' {
      if("$($n.Operator)" -notin ('Plus Minus Multiply Divide Rem And Or Join Ieq Ine Igt Ilt Ige Ile Ceq Cne Cgt Clt Cge Cle Is IsNot Icontains Inotin Iin Inotcontains Imatch Inotmatch Isplit Ireplace DotDot Format' -split ' ')){ Deny 'operator' }
    }
    'UnaryExpressionAst' {
      if("$($n.TokenKind)" -in 'PostfixPlusPlus','PlusPlus','PostfixMinusMinus','MinusMinus'){ Target $n.Child }
      elseif("$($n.TokenKind)" -notin 'Not','Exclaim','Minus','Plus','Join','Comma'){ Deny 'unary' }
    }
    default { Deny 'syntax-node' }
  }
}
[Console]::Out.Write('ok')
`

function locateShell() {
  // Avoid the implicit Windows lookup in a project-controlled current directory.
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir) || dir.startsWith('\\\\')) continue
    const file = join(dir, process.platform === 'win32' ? 'pwsh.exe' : 'pwsh')
    if (existsSync(file)) return file
  }
}

const executable = locateShell()
const command = Buffer.from(parser, 'utf16le').toString('base64')
const reject = reason => ({ allow: false, reason })

export function auditScript(code) {
  if (typeof code !== 'string' || !code.trim() || code.length > 50000 ||
      /[\0\x60]|#\s*requires|\busing\s+(?:module|assembly)|^[ \t]*--%/im.test(code.replace(/"(?:\x60[rnt])+"/g, '""'))) return reject('source')
  if (!executable) return reject('parser-unavailable')
  const result = spawnSync(executable, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand', command], {
    input: code, encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 16384
  })
  if (result.error || result.status !== 0 || result.stderr || !/^[a-z-]+$/.test(result.stdout)) return reject('parser-failure')
  return result.stdout === 'ok' ? { allow: true, reason: 'ok' } : reject(result.stdout)
}
