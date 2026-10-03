# Выпуск без ключа в GitHub Actions

GitHub собирает Windows x64 и macOS arm64 без приватного ключа обновлений. Сохраняются текущие release gates, Cargo-кэши, публичный ключ установленного приложения и резервная выгрузка macOS в приватный draft release при исчерпании Actions storage. Неподписанные пакеты лежат в `artifacts/unsigned`, отдельно от готовых выпусков. Android использует прежнюю локальную подпись APK/AAB и в эти workflow не входит.

Подпись обновления выполняется на доверенном Windows-компьютере или Mac. Windows использует существующий ключ и пароль из DPAPI credential в `%LOCALAPPDATA%/Takt/signing`; Mac — уже подготовленный `~/Library/Application Support/Takt/signing/desktop-updater.json` с правами 600. Автоматического получения ключа с VPS в новом шаге нет. На доверенном Linux-хосте можно явно задать `TAKT_DESKTOP_SIGNING_FILE` на существующий защищённый комплект; публичный ключ обязан совпасть с `scripts/takt-updater.pub`. Отдельный сетевой сервис подписи не требуется.

Запускайте инструменты из проверенного checkout с установленными доверенными зависимостями. Не запускайте код из скачанных артефактов рядом с ключами. Хеши подтверждают неизменность одобренных файлов, но не доказывают безвредность исполняемого кода: перед подписью нужно проверить изменения коммита, логи тестов и саму сборку на отдельной тестовой машине.

## Подготовка

Выпустите изменения процесса в `development`, затем запустите нужный workflow с полным SHA текущего development. Для подготовки принимается только успешный ручной запуск этого workflow на `development`, чей `head_sha` совпадает с указанным коммитом. Старые сборки с другого SHA не подставляются автоматически.

```sh
gh workflow run build-windows.yml --ref development -f ref=FULL_COMMIT_SHA
# После успешного завершения:
node scripts/release-offline.mjs prepare --run RUN_ID --commit FULL_COMMIT_SHA --platform windows --version X.Y.Z --out artifacts/review/windows-RUN_ID
```

Для macOS используйте `build-macos.yml`, `--platform macos` и отдельный каталог. Если workflow сохранил файлы в приватный draft release, добавьте `--source draft`. Сохраняется полный комплект DMG, ZIP и updater TAR.GZ. `scripts/build-windows-from-macos.sh` теперь заканчивается подготовкой неподписанной сборки для review.

Команда скачивает только пакет выбранного запуска, проверяет состав файлов, формирует `review.json` с SHA коммита, номером запуска, версией, размером и SHA-256 каждого файла. В конце показывает `Review SHA256`. Это подготовка к решению владельца, а не автоматическое разрешение подписывать.

## Отдельное подтверждение и подпись

После проверки и разрешения владельца именно на показанный `Review SHA256`:

```sh
node scripts/release-offline.mjs sign --dir artifacts/review/windows-RUN_ID --approve-sha256 APPROVED_REVIEW_SHA256 --out artifacts/signed/windows-RUN_ID
node scripts/release-offline.mjs verify --dir artifacts/signed/windows-RUN_ID
```

`sign` повторно проверяет GitHub run и все хеши до загрузки ключа, копирует одобренные байты в новый каталог, подписывает updater-пакет и manifest через Tauri CLI и криптографически проверяет результат. Изменённый manifest, подменённый пакет, другой ключ, неуспешный run и существующий выходной каталог отклоняются. Ключ передаётся только дочернему signer через окружение, не аргументами командной строки; его вывод не попадает в логи.

Это подпись Tauri updater, а не покупка сертификатов Authenticode/Apple Developer. Прежняя ad-hoc подпись macOS сохраняется; отдельная Apple notarization здесь не добавляется. Обновления используют прежнюю криптографическую идентичность.

## Публикация

Подпись сама по себе ничего не отправляет пользователям. После отдельного решения о публикации на Windows:

```powershell
./scripts/publish-app-updates.ps1 -AppsDirectory artifacts/signed/windows-RUN_ID
```

Publisher проверяет подписанный manifest, если он присутствует, а подпись каждого desktop updater проверяет всегда. Прежние локально собранные подписанные пакеты также поддерживаются. Смена серверной версии и выпуск установщиков в рамках настройки этого механизма не выполняются.

## Отключение старого доступа

После публикации новых workflow удалить репозиторный секрет `TAKT_RELEASE_VPS_SSH_KEY` и отозвать только SSH-ключ `takt-github-windows-builder` с fingerprint `SHA256:yWP++Y8PCuRpu5emIOrUpWFzHqQeMIyh/+2Vwi/IJ18`, который ранее возвращал signing bundle. Административные SSH-ключи и сама постоянная подпись сохраняются. Environment `release-signing` больше не нужен для сборок. Старые workflow из истории после отзыва не смогут получать ключ; запускайте обновлённые workflow из development.

Нативную сборку и реальное обновление установленного приложения нужно проверить при следующем отдельно разрешённом выпуске; тестовые подписи не заменяют эту проверку.
