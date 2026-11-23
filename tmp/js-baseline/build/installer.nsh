!macro customUnInstall
  IfSilent done
  StrCpy $0 "$INSTDIR\data"
  IfFileExists "$0\.scrutario-owned" 0 done
  MessageBox MB_ICONQUESTION|MB_YESNO|MB_DEFBUTTON2 "Remove Scrutario local data as well?$\r$\n$\r$\nThis deletes imported documents, OCR text, indexes, capability packages, training data, caches and logs.$\r$\nOnly this marked directory will be removed:$\r$\n$0$\r$\n$\r$\nChoose No to keep the data for a later install." IDYES removeData IDNO done
  removeData:
    RMDir /r "$0"
  done:
!macroend
