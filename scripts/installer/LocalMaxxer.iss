#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef Stage
  #error Pass /DStage=<folder with the packaged app>
#endif
#ifndef OutDir
  #define OutDir "."
#endif
#ifndef RepoRoot
  #define RepoRoot "..\.."
#endif
#ifndef IconFile
  #define IconFile RepoRoot + "\app\assets\icon.ico"
#endif

[Setup]
AppId={{34B3DE08-3D5C-4257-A22F-D453CB2F9531}
AppName=LocalMaxxer
AppVersion={#AppVersion}
AppVerName=LocalMaxxer {#AppVersion}
AppPublisher=LocalMaxxer contributors
AppPublisherURL=https://github.com/LocalMaxxer/LocalMaxxer
AppSupportURL=https://github.com/LocalMaxxer/LocalMaxxer/issues
AppUpdatesURL=https://github.com/LocalMaxxer/LocalMaxxer/releases
VersionInfoVersion={#AppVersion}
VersionInfoCompany=LocalMaxxer contributors
VersionInfoDescription=LocalMaxxer Setup
VersionInfoProductName=LocalMaxxer
VersionInfoProductVersion={#AppVersion}
DefaultDirName={autopf}\LocalMaxxer
DefaultGroupName=LocalMaxxer
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableDirPage=no
DisableReadyPage=no
LicenseFile={#RepoRoot}\LICENSE
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog commandline
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=classic
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\LocalMaxxer.exe
UninstallDisplayName=LocalMaxxer
OutputDir={#OutDir}
OutputBaseFilename=LocalMaxxer-Win64-Setup
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes
CloseApplications=yes
ChangesEnvironment=yes
RestartApplications=no

[Messages]
LicenseAccepted=I &agree to the terms of the MIT License
LicenseNotAccepted=I &do not agree

[Tasks]
Name: "startmenu"; Description: "Create a &Start menu shortcut"; GroupDescription: "Shortcuts:"
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[InstallDelete]
Type: filesandordirs; Name: "{app}\resources\app"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\LocalMaxxer"; Filename: "{app}\LocalMaxxer.exe"; IconFilename: "{app}\resources\app\assets\icon.ico"; Tasks: startmenu
Name: "{autodesktop}\LocalMaxxer"; Filename: "{app}\LocalMaxxer.exe"; IconFilename: "{app}\resources\app\assets\icon.ico"; Tasks: desktopicon

[Run]
Filename: "{win}\explorer.exe"; Parameters: """{app}\LocalMaxxer.exe"""; Description: "Launch LocalMaxxer"; Flags: nowait postinstall skipifsilent
Filename: "{win}\explorer.exe"; Parameters: """{app}\LocalMaxxer.exe"""; Flags: nowait; Check: IsUpdate

[UninstallDelete]
Type: filesandordirs; Name: "{app}\resources"

[Code]
function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;

procedure SetPath(Add: Boolean);
var
  Root, P: Integer;
  Key, Old, Rest, Item, Dir, Kept: String;
  First, Found: Boolean;
begin
  if IsAdminInstallMode then
  begin
    Root := HKEY_LOCAL_MACHINE;
    Key := 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';
  end
  else
  begin
    Root := HKEY_CURRENT_USER;
    Key := 'Environment';
  end;
  Old := '';
  if not RegQueryStringValue(Root, Key, 'Path', Old) and RegValueExists(Root, Key, 'Path') then
    exit;
  Dir := ExpandConstant('{app}\bin');
  Rest := Old;
  Kept := '';
  First := True;
  Found := False;
  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P = 0 then
    begin
      Item := Rest;
      Rest := '';
    end
    else
    begin
      Item := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end;
    if CompareText(RemoveBackslashUnlessRoot(Item), Dir) = 0 then
    begin
      if Add then
        exit;
      Found := True;
    end
    else
    begin
      if not First then
        Kept := Kept + ';';
      Kept := Kept + Item;
      First := False;
    end;
  end;
  if Add then
  begin
    if (Kept <> '') and (Kept[Length(Kept)] <> ';') then
      Kept := Kept + ';';
    Kept := Kept + Dir;
  end
  else if not Found then
    exit;
  RegWriteExpandStringValue(Root, Key, 'Path', Kept);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    SetPath(True);
end;

{ An API that lmx started outlives the app and keeps the engine file open. Only this install's engine is stopped. }
procedure StopEngine;
var
  Engine: String;
  Code: Integer;
begin
  Engine := ExpandConstant('{app}\resources\engine\lmx-engine.exe');
  StringChangeEx(Engine, '''', '''''', True);
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -ExecutionPolicy Bypass -Command "Get-Process lmx-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ''' + Engine + ''' } | ForEach-Object { $_.Kill(); $_.WaitForExit(5000) }"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Data, Models: String;
begin
  if CurUninstallStep = usUninstall then
    StopEngine;
  if CurUninstallStep = usPostUninstall then
    SetPath(False);
  if CurUninstallStep = usPostUninstall then
  begin
    Data := ExpandConstant('{userappdata}\LocalMaxxer');
    Models := ExpandConstant('{localappdata}\LocalMaxxer');
    if (not UninstallSilent) and (DirExists(Data) or DirExists(Models)) then
      if MsgBox('Do you also want to delete your downloaded AI models, chats and settings?' + #13#10#13#10 + 'They are kept by default, so installing LocalMaxxer again picks them up. Deleting them cannot be undone.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      begin
        DelTree(Data, True, True, True);
        DelTree(Models, True, True, True);
      end;
  end;
end;
