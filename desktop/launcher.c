#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static unsigned long long textLength(const wchar_t* text) {
  unsigned long long length = 0;
  while (text[length] != 0) length += 1;
  return length;
}

static int copyText(wchar_t* destination, unsigned long long capacity, const wchar_t* source) {
  unsigned long long length = textLength(source);
  if (length + 1 > capacity) return 0;
  for (unsigned long long index = 0; index <= length; index += 1) destination[index] = source[index];
  return 1;
}

static int appendText(wchar_t* destination, unsigned long long capacity, const wchar_t* source) {
  unsigned long long current = textLength(destination);
  unsigned long long length = textLength(source);
  if (current + length + 1 > capacity) return 0;
  for (unsigned long long index = 0; index <= length; index += 1) destination[current + index] = source[index];
  return 1;
}

static int appendPath(wchar_t* destination, unsigned long long capacity, const wchar_t* part) {
  unsigned long long current = textLength(destination);
  if (current > 0 && (destination[current - 1] == L'\\' || destination[current - 1] == L'/') && part[0] == L'\\') {
    return appendText(destination, capacity, part + 1);
  }
  return appendText(destination, capacity, part);
}

static void clearMemory(void* memory, unsigned long long size) {
  volatile unsigned char* bytes = (volatile unsigned char*)memory;
  while (size > 0) {
    *bytes = 0;
    bytes += 1;
    size -= 1;
  }
}

static void fail(const wchar_t* message) {
  MessageBoxW(0, message, L"Little Tavern", MB_OK | MB_ICONERROR);
  ExitProcess(1);
}

void WINAPI LauncherEntry(void) {
  const unsigned long long capacity = 32768;
  wchar_t* storage = (wchar_t*)HeapAlloc(GetProcessHeap(), 0, capacity * 4 * sizeof(wchar_t));
  if (storage == 0) fail(L"Little Tavern could not allocate memory.");
  wchar_t* appDir = storage;
  wchar_t* electronPath = storage + capacity;
  wchar_t* commandLine = storage + capacity * 2;

  DWORD pathLength = GetModuleFileNameW(0, appDir, (DWORD)capacity);
  if (pathLength == 0 || pathLength >= capacity) fail(L"Little Tavern could not determine its own folder.");
  unsigned long long slash = pathLength;
  while (slash > 0) {
    wchar_t character = appDir[slash - 1];
    if (character == L'\\' || character == L'/') break;
    slash -= 1;
  }
  if (slash == 0) fail(L"Little Tavern could not determine its own folder.");
  if (slash == 1) {
    appDir[1] = 0;
  } else if (slash == 3 && appDir[1] == L':') {
    appDir[slash] = 0;
  } else {
    appDir[slash - 1] = 0;
  }

  if (!copyText(electronPath, capacity, appDir)) fail(L"The launcher folder path is too long.");
  unsigned long long baseLength = textLength(electronPath);
  if (!appendPath(electronPath, capacity, L"\\desktop\\node_modules\\electron\\dist\\LittleTavern.exe")) fail(L"The launcher folder path is too long.");
  DWORD attributes = GetFileAttributesW(electronPath);
  int desktopLayout = 0;
  if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
    electronPath[baseLength] = 0;
    if (!appendPath(electronPath, capacity, L"\\desktop\\node_modules\\electron\\dist\\electron.exe")) fail(L"The launcher folder path is too long.");
    attributes = GetFileAttributesW(electronPath);
  }
  if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY) == 0) {
    desktopLayout = 1;
  } else {
    electronPath[baseLength] = 0;
    if (!appendPath(electronPath, capacity, L"\\node_modules\\electron\\dist\\LittleTavern.exe")) fail(L"The desktop folder path is too long.");
    attributes = GetFileAttributesW(electronPath);
    if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
      electronPath[baseLength] = 0;
      if (!appendPath(electronPath, capacity, L"\\node_modules\\electron\\dist\\electron.exe")) fail(L"The desktop folder path is too long.");
      attributes = GetFileAttributesW(electronPath);
    }
    if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
      commandLine[0] = 0;
      appendText(commandLine, capacity * 2, L"Electron is not installed for the desktop app.\n\nExpected LittleTavern.exe or electron.exe in:\n");
      if (!copyText(electronPath, capacity, appDir)) fail(L"The launcher folder path is too long.");
      if (!appendPath(electronPath, capacity, L"\\desktop\\node_modules\\electron\\dist")) fail(L"The launcher folder path is too long.");
      appendText(commandLine, capacity * 2, electronPath);
      appendText(commandLine, capacity * 2, L"\n");
      electronPath[baseLength] = 0;
      if (!appendPath(electronPath, capacity, L"\\node_modules\\electron\\dist")) fail(L"The desktop folder path is too long.");
      appendText(commandLine, capacity * 2, electronPath);
      appendText(commandLine, capacity * 2, L"\n\nRun npm install in the desktop folder first.");
      fail(commandLine);
    }
  }
  if (desktopLayout && !appendPath(appDir, capacity, L"\\desktop")) fail(L"The desktop folder path is too long.");

  commandLine[0] = 0;
  if (!appendText(commandLine, capacity * 2, L"\"")) fail(L"The desktop folder path is too long.");
  if (!appendText(commandLine, capacity * 2, electronPath)) fail(L"The desktop folder path is too long.");
  if (!appendText(commandLine, capacity * 2, L"\" \"")) fail(L"The desktop folder path is too long.");
  if (!appendText(commandLine, capacity * 2, appDir)) fail(L"The desktop folder path is too long.");
  unsigned long long appDirLength = textLength(appDir);
  if (appDirLength > 0 && appDir[appDirLength - 1] == L'\\') {
    if (!appendText(commandLine, capacity * 2, L"\\")) fail(L"The desktop folder path is too long.");
  }
  if (!appendText(commandLine, capacity * 2, L"\"")) fail(L"The desktop folder path is too long.");

  STARTUPINFOW startupInfo;
  PROCESS_INFORMATION processInfo;
  clearMemory(&startupInfo, sizeof(startupInfo));
  clearMemory(&processInfo, sizeof(processInfo));
  startupInfo.cb = sizeof(startupInfo);

  if (!CreateProcessW(electronPath, commandLine, 0, 0, FALSE, 0, 0, appDir, &startupInfo, &processInfo)) {
    wsprintfW(commandLine, L"Could not start Little Tavern (error %lu).", GetLastError());
    fail(commandLine);
  }

  CloseHandle(processInfo.hThread);
  CloseHandle(processInfo.hProcess);
  HeapFree(GetProcessHeap(), 0, storage);
  ExitProcess(0);
}
