package chat.meguneri.takt

import androidx.core.content.FileProvider

// A separate provider keeps the updater's grant limited to its own cache folder.
class AppUpdateFileProvider : FileProvider()
