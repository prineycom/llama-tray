' Silent launcher: runs node/tray.js with no console window.
Set fso = CreateObject("Scripting.FileSystemObject")
tray = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "node\tray.js")
CreateObject("WScript.Shell").Run "node """ & tray & """", 0, False
