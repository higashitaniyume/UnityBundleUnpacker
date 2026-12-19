; UnityBundleUnpacker Inno Setup 6 Installer Script
; Supports both Full Self-Contained (.NET 10 + Embedded Python + CLI) and Framework-Dependent (App + CLI) packages.

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\_stage\full"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "UnityBundleUnpacker-v1.0.0-win-x64-full-setup"
#endif
#ifndef VariantLabel
  #define VariantLabel "Full Self-Contained"
#endif

#define AppName "UnityBundleUnpacker"
#define AppPublisher "higashitaniyume"
#define AppURL "https://github.com/higashitaniyume/UnityBundleUnpacker"
#define AppExeName "UnityBundleUnpacker.exe"
#define CliExeName "UnityBundleUnpacker.Cli.exe"

[Setup]
AppId={{A7C5E14B-3F8A-4D29-9C62-8E11D4A0F7B3}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion} ({#VariantLabel})
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
AllowNoIcons=yes
LicenseFile=..\LICENSE
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ChangesEnvironment=yes
CloseApplications=yes
RestartApplications=no
UninstallDisplayName={#AppName} ({#VariantLabel})
UninstallDisplayIcon={app}\{#AppExeName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式 / Create a desktop shortcut"; GroupDescription: "快捷方式 / Shortcuts:"
Name: "contextmenu"; Description: "添加到资源管理器右键菜单（文件夹与单文件）/ Add to Explorer context menu (folders & files)"; GroupDescription: "系统集成 / System Integration:"
Name: "addtopath"; Description: "将安装目录加入 PATH（终端可直接使用 UnityBundleUnpacker.Cli）/ Add install directory to PATH (CLI)"; GroupDescription: "系统集成 / System Integration:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon

[Registry]
; Explorer context menu on folders
Root: HKA; Subkey: "Software\Classes\Directory\shell\{#AppName}"; ValueType: string; ValueData: "使用 UnityBundleUnpacker 打开"; Flags: uninsdeletekey; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\shell\{#AppName}"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\{#AppExeName}"",0"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\shell\{#AppName}\command"; ValueType: string; ValueData: """{app}\{#AppExeName}"" ""%1"""; Tasks: contextmenu

; Explorer context menu on folder background
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\{#AppName}"; ValueType: string; ValueData: "使用 UnityBundleUnpacker 打开此目录"; Flags: uninsdeletekey; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\{#AppName}"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\{#AppExeName}"",0"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\{#AppName}\command"; ValueType: string; ValueData: """{app}\{#AppExeName}"" ""%V"""; Tasks: contextmenu

; Explorer context menu on single files (bundles, __data, zips, .bnk/.pck/.wem)
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}"; ValueType: string; ValueData: "使用 UnityBundleUnpacker 解包"; Flags: uninsdeletekey; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}"; ValueType: string; ValueName: "Icon"; ValueData: """{app}\{#AppExeName}"",0"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\*\shell\{#AppName}\command"; ValueType: string; ValueData: """{app}\{#AppExeName}"" ""%1"""; Tasks: contextmenu

[Run]
Filename: "{app}\{#AppExeName}"; Description: "启动 {#AppName} / Launch {#AppName}"; Flags: nowait postinstall skipifsilent

[Code]
const
  EnvKeyUser = 'Environment';
  EnvKeyMachine = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';

function GetEnvRootKey: Integer;
begin
  if IsAdminInstallMode then
    Result := HKEY_LOCAL_MACHINE
  else
    Result := HKEY_CURRENT_USER;
end;

function GetEnvSubKey: string;
begin
  if IsAdminInstallMode then
    Result := EnvKeyMachine
  else
    Result := EnvKeyUser;
end;

function NormalizePathSegment(const Value: string): string;
begin
  Result := Trim(Value);
  while (Length(Result) > 1) and (Result[Length(Result)] = '\') do
    Delete(Result, Length(Result), 1);
end;

procedure AddDirToPath(const DirToAdd: string);
var
  Paths, NormTarget, Token, Rest, Updated: string;
  P: Integer;
  Found: Boolean;
begin
  NormTarget := NormalizePathSegment(DirToAdd);
  if NormTarget = '' then Exit;

  if not RegQueryStringValue(GetEnvRootKey, GetEnvSubKey, 'Path', Paths) then
    Paths := '';

  Found := False;
  Rest := Paths;
  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P > 0 then
    begin
      Token := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end
    else
    begin
      Token := Rest;
      Rest := '';
    end;
    if CompareText(NormalizePathSegment(Token), NormTarget) = 0 then
    begin
      Found := True;
      Break;
    end;
  end;

  if Found then Exit;

  if (Paths <> '') and (Paths[Length(Paths)] <> ';') then
    Updated := Paths + ';' + NormTarget
  else
    Updated := Paths + NormTarget;

  RegWriteExpandStringValue(GetEnvRootKey, GetEnvSubKey, 'Path', Updated);
end;

procedure RemoveDirFromPath(const DirToRemove: string);
var
  Paths, NormTarget, Token, Rest, Rebuilt: string;
  P: Integer;
  Changed: Boolean;
begin
  NormTarget := NormalizePathSegment(DirToRemove);
  if NormTarget = '' then Exit;

  if not RegQueryStringValue(GetEnvRootKey, GetEnvSubKey, 'Path', Paths) then
    Exit;

  Rebuilt := '';
  Changed := False;
  Rest := Paths;
  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P > 0 then
    begin
      Token := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end
    else
    begin
      Token := Rest;
      Rest := '';
    end;

    if Trim(Token) = '' then Continue;

    if CompareText(NormalizePathSegment(Token), NormTarget) = 0 then
    begin
      Changed := True;
    end
    else
    begin
      if Rebuilt <> '' then
        Rebuilt := Rebuilt + ';' + Token
      else
        Rebuilt := Token;
    end;
  end;

  if Changed then
    RegWriteExpandStringValue(GetEnvRootKey, GetEnvSubKey, 'Path', Rebuilt);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('addtopath') then
  begin
    AddDirToPath(ExpandConstant('{app}'));
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveDirFromPath(ExpandConstant('{app}'));
  end;
end;
