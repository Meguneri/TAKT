#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

// Only called on a Tauri blocking worker. The OS may keep the authorization
// sheet open while the main thread continues to handle window events.
int takt_notification_permission(int interactive) {
    @autoreleasepool {
        if ([NSThread isMainThread] || !NSBundle.mainBundle.bundleIdentifier.length) return -1;
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int result = -1;
        if (interactive) {
            UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                | UNAuthorizationOptionBadge;
            [center requestAuthorizationWithOptions:options completionHandler:^(BOOL granted, NSError *error) {
                if (!error) result = granted ? 1 : 2;
                dispatch_semaphore_signal(done);
            }];
        } else {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusNotDetermined: result = 0; break;
                    case UNAuthorizationStatusDenied: result = 2; break;
                    case UNAuthorizationStatusAuthorized:
                    case UNAuthorizationStatusProvisional: result = 1; break;
                    default: break;
                }
                dispatch_semaphore_signal(done);
            }];
        }
        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (interactive ? 55 : 4) * NSEC_PER_SEC);
        if (dispatch_semaphore_wait(done, deadline)) return -1;
        return result;
    }
}
