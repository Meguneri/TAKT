# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# These deliberately narrow bridges expose safe-area measurements, launcher
# icon selection and authenticated downloads to the production WebView.
-keepclassmembers class chat.meguneri.takt.NativeInsetsBridge {
   @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class chat.meguneri.takt.AppStateBridge {
   @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class chat.meguneri.takt.LauncherIconBridge {
   @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class chat.meguneri.takt.DownloadBridge {
   @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class chat.meguneri.takt.NativePushBridge {
   @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class chat.meguneri.takt.AppUpdateBridge {
   @android.webkit.JavascriptInterface <methods>;
}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
