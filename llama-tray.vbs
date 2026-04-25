' Silent launcher for the llama.cpp tray (Node.js version)
Set sh  = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeDir   = scriptDir & "\node"
cmd = "cmd /c cd /d """ & nodeDir & """ && node tray.js"
sh.Run cmd, 0, False
