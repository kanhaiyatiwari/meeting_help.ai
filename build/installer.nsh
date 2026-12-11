; Extra installer steps for TalkBini (electron-builder includes this file automatically).
;
; Ctrl+Alt+X must open TalkBini even when it is fully closed. Only Windows can do that:
; a Start Menu shortcut with a "Shortcut key" is watched by Explorer, which launches the app
; when the key is pressed. If TalkBini is already running, the new launch just toggles the
; running window (see second-instance in main.js). There is deliberately NO Desktop icon.

!macro customInstall
  CreateShortCut "$SMPROGRAMS\TalkBini.lnk" "$INSTDIR\TalkBini.exe" "" "$INSTDIR\TalkBini.exe" 0 SW_SHOWNORMAL "CONTROL|ALT|X" "TalkBini"
!macroend

!macro customUnInstall
  ; Remove "Start with Windows" so nothing tries to launch the uninstalled app at login.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "TalkBini"
!macroend
