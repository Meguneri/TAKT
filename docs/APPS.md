# Приложения Takt для Android и Windows

Один клиент используется в браузере, устанавливаемом PWA и нативной оболочке Tauri. Такой подход сохраняет одинаковые чаты, темы, медиа, звонки и исправления на обеих платформах.

## Устанавливаемая версия без сборки

Опубликованный Takt можно установить прямо сейчас:

- Android: открыть сайт в Chrome, затем выбрать «Установить приложение» в профиле Takt или в меню браузера;
- Windows: открыть сайт в Edge или Chrome и выбрать «Установить приложение».

Установленная версия запускается в отдельном окне, получает собственную иконку и использует тот же безопасный HTTPS-сеанс. Сервис-воркер регистрируется при запуске, кеширует только публичные статические файлы и не сохраняет API-ответы или переписку в Cache Storage.

## Нативные пакеты

Исходники общей оболочки находятся в `src-tauri/`, а локальный экран запуска — в `native-shell/`. После него приложение переходит только на production-адрес `https://151.243.181.177/`. У удалённой страницы нет разрешения вызывать Tauri IPC.

Для сборки нужны Node.js, Rust и системные зависимости Tauri. Windows также требует Microsoft C++ Build Tools и WebView2. Android требует Android Studio, JDK 17, Android SDK/NDK и добавленные Rust targets.

```powershell
npm install
npm run build:icons
npm run app:build:windows
```

Первая подготовка Android и последующая сборка:

```powershell
npm run app:android:init
npm run app:android:build
```

Результаты Windows появляются в `src-tauri/target/release/bundle/`, Android — в созданном Tauri каталоге `src-tauri/gen/android/app/build/outputs/`.

Ключи подписи, пароли и store credentials не добавляются в Git. Перед публичным выпуском нужны отдельные signing keys, Android application id `chat.meguneri.takt`, Windows identity/publisher и проверка обновлений. Push в Android WebView необходимо подключить через нативный транспорт (FCM); браузерную Web Push-подписку нельзя считать его заменой.
