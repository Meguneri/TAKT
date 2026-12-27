#!/usr/bin/env python3
"""Create or run a source-only SwiftUI kit. Never publishes, signs a feed or modifies Tauri."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
import zipfile

BUNDLE_ID = "chat.meguneri.takt.swiftui"
NAME = "Такт Native.app"
MAXIMUM = 100 * 1024 * 1024
BINARY = "TaktMac"
SWIFT = "macOS"
RUST = "crypto/takt-private-mac"
ENTITLEMENTS = {"com.apple.security.device.audio-input": True, "com.apple.security.device.camera": True}


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def output(*args, **kwargs):
    return subprocess.check_output([str(a) for a in args], text=True, **kwargs).strip()


def run(*args, **kwargs):
    subprocess.run([str(a) for a in args], check=True, **kwargs)


def include(name):
    if name in {"macOS/Package.swift", "src-tauri/icons/icon.icns", "src-tauri/src/private_transport.rs",
                "static/images/cosmos-real-sky-fast.jpg", "static/packs/emoji.json"}:
        return True
    return bool(re.fullmatch(
        r"(?:macOS/(?:Sources/(?:TaktCore|TaktMac)|Checks|Tests/TaktCoreTests)/\w+\.swift"
        r"|macOS/PrivateBridge/(?:TaktPrivate\.h|module\.modulemap)"
        r"|macOS/Resources/(?:en|ru)\.lproj/(?:InfoPlist|Localizable)\.strings"
        r"|static/images/kda-desktop-[a-z-]+\.(?:webp|jpg)|static/sounds/[a-z]+-v1\.wav"
        r"|static/packs/(?:hots|takt)/(?:catalog\.json|[a-z0-9-]+\.svg)"
        r"|crypto/takt-(?:mls|private|private-mac)/(?:src/[\w/]+\.rs|Cargo\.(?:toml|lock)))",name))


def resource(name):
    path = PurePosixPath(name)
    if name == "src-tauri/icons/icon.icns":
        return "Takt.icns"
    if name.startswith("macOS/Resources/"):
        return name[len("macOS/Resources/"):]
    if name.startswith("static/"):
        return "catalog-" + path.parent.name + ".json" if path.name == "catalog.json" else path.name
    return None


def validate(names):
    required = {"macOS/Package.swift", "macOS/Sources/TaktMac/TaktApp.swift",
                "macOS/Checks/Contract.swift", "macOS/PrivateBridge/TaktPrivate.h",
                "src-tauri/src/private_transport.rs", RUST + "/Cargo.lock", "crypto/takt-mls/src/lib.rs",
                "static/images/cosmos-real-sky-fast.jpg", "src-tauri/icons/icon.icns",
                "static/packs/takt/catalog.json","static/packs/hots/catalog.json","static/packs/emoji.json"}
    check(required.issubset(names), "В комплекте отсутствуют необходимые файлы")
    destinations = [resource(n).casefold() for n in names if resource(n)]
    check(len(destinations) == len(set(destinations)), "Совпадают имена ресурсов")
    check(sum(1 for n in names if n.endswith(".wav")) == 10, "Проверьте звуки уведомлений")
    check(sum(1 for n in names if "/kda-desktop-" in n) == 9, "Проверьте число фонов")
    for name in names:
        check(include(name) and PurePosixPath(name).as_posix() == name and ".." not in name,
              "Недопустимый файл комплекта")


def pack(destination):
    root = Path(__file__).resolve().parents[1]
    git = ("git", "-C", root)
    paths = sorted(x for x in output(*git,"ls-files","-z").split("\0") if include(x))
    validate(paths)
    version = json.loads((root / "package.json").read_bytes())["version"]
    check(not output(*git, "status", "--porcelain", "--", *paths, "package.json",
                     "scripts/package-macos-native.py", "macOS"), "Сначала зафиксируйте изменения исходников Mac")
    commit = output(*git, "rev-parse", "HEAD")
    count = int(output(*git, "rev-list", "--count", "HEAD"))
    meta = {"commit":commit, "version":version, "revision": count, "files":{}}
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=5) as out:
        for name in paths:
            file = root / name
            check(file.is_file() and not file.is_symlink(), "Некорректный источник")
            data = file.read_bytes()
            meta["files"][name] = sha(data)
            out.writestr("source/"+name,data)
        out.writestr("manifest.json",json.dumps(meta,ensure_ascii=False,sort_keys=True))
        out.writestr("__main__.py",Path(__file__).read_bytes())
    print(destination, version, commit, sha(destination.read_bytes()))


def inspect(kit):
    infos = kit.infolist()
    names = {f.filename for f in infos}
    check(len(infos) == len(names) and len(infos) <= 500 and
          sum(f.file_size for f in infos) < MAXIMUM, "Проверьте размер и состав комплекта")
    meta = json.loads(kit.read("manifest.json"))
    check(re.fullmatch(r"\d+\.\d+\.\d+",meta["version"]) and
          re.fullmatch(r"[a-f0-9]{40}",meta["commit"]) and
          0 < meta["revision"] <= 999999999, "Некорректные сведения о версии")
    validate(meta["files"])
    check(names == {"source/"+n for n in meta["files"]} | {"manifest.json","__main__.py"},
          "Найдены посторонние файлы")
    for path,digest in meta["files"].items():
        check(sha(kit.read("source/"+path)) == digest, "Контрольная сумма не совпала · "+path)
    return meta


def unpack(kit,meta,base):
    # Never build a local, mutable working copy or merge into an old tree.
    src = Path(tempfile.mkdtemp(prefix=meta["commit"][:12]+"-",dir=base))
    for name in meta["files"]:
        file = src / name
        file.parent.mkdir(parents=True,exist_ok=True)
        with file.open("xb") as out:
            out.write(kit.read("source/"+name))
    return src


def updater(feed,key,identity,private):
    if not (feed or key):
        return {}
    check(feed and key and identity != "-" and not private, "Для Sparkle нужны подписанная обычная сборка, адрес и открытый ключ")
    url = urlsplit(feed)
    check(url.scheme == "https" and url.hostname and url.username is None and url.password is None
          and url.port in (None,443) and not url.query and not url.fragment and url.path.endswith(".xml"),
          "Укажите HTTPS-адрес ленты Sparkle без параметров авторизации")
    check(re.fullmatch(r"[A-Za-z0-9+/]{43}=",key) and len(base64.b64decode(key,validate=True)) == 32,
          "Ожидается открытый ключ Sparkle Ed25519")
    return {"SUPublicEDKey":key,"SUFeedURL":feed,"SUEnableAutomaticChecks":True,
            "SUAutomaticallyUpdate":False,"SUScheduledCheckInterval":21600}


def info(meta,args):
    suffix = ".review" if args.private_review else ""
    version = args.build_number or meta["revision"]
    check(0 < version <= 999999999, "Проверьте номер сборки")
    data = {
        "CFBundleExecutable":BINARY, "CFBundleIconFile":"Takt.icns", "CFBundlePackageType":"APPL",
        "CFBundleIdentifier":BUNDLE_ID + suffix, "CFBundleDisplayName":"Такт Native" + (" Review" if suffix else ""),
        "CFBundleName":"Такт Native" + (" Review" if suffix else ""), "CFBundleDevelopmentRegion":"ru",
        "CFBundleInfoDictionaryVersion":"6.0", "CFBundleVersion":str(version),
        "CFBundleShortVersionString":meta["version"], "TaktSource":meta["commit"],
        "NSPrincipalClass":"NSApplication", "LSMinimumSystemVersion":"14.0", "NSHighResolutionCapable":True,
        "LSApplicationCategoryType":"public.app-category.social-networking",
        "NSMicrophoneUsageDescription":"Микрофон нужен для звонков и голосовых сообщений.",
        "NSCameraUsageDescription":"Камера нужна для видеозвонков.",
        "NSSpeechRecognitionUsageDescription":"Диктовка и расшифровка голосовых выполняются на этом устройстве.",
        "NSDownloadsFolderUsageDescription":"Такт сохраняет файлы по вашему выбору.",
    }
    if not args.private_review:
        data["CFBundleURLTypes"] = [{"CFBundleTypeRole":"Viewer","CFBundleURLName":BUNDLE_ID+".invite","CFBundleURLSchemes":["takt"]}]
    data.update(updater(args.feed,args.public_key,args.identity,args.private_review))
    return data


def frameworks(bin_dir,program):
    load = output("xcrun","otool","-L",program).splitlines()[1:]
    required = {}
    for line in load:
        install_name = line.strip().split(" (compatibility",1)[0]
        check(not install_name.startswith(("/Users/", "/private/", "/var/", "/tmp/")), "Непереносимая зависимость "+install_name)
        if not install_name.startswith("@rpath/"):
            continue
        name = install_name[7:].split("/")[0]
        if name.startswith("libswift") and name.endswith(".dylib"):
            continue
        check(name in ("WebRTC.framework","Sparkle.framework"), "Неизвестная зависимость "+name)
        source = bin_dir / name
        check(source.is_dir() and (bin_dir / install_name[7:]).is_file(), "Не найден фреймворк "+name)
        required[name] = source.resolve()
    check("Sparkle.framework" in required, "Проверка Sparkle не пройдена")
    return required


def codesign(path,identity,entitlements=None):
    args = ["codesign","--force","--sign",identity]
    if identity != "-":
        args.extend(["--timestamp","--options","runtime"])
    if entitlements:
        args.extend(["--entitlements",entitlements])
    run(*args,path)


def verify(bundle,identifier):
    check(not bundle.is_symlink() and bundle.is_dir(), "Проверьте папку приложения")
    props = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
    check(props["CFBundleIdentifier"] == identifier and props["CFBundleExecutable"] == BINARY,
          "Найдено другое приложение, замена отменена")
    run("codesign","--verify","--strict","--deep",bundle)
    return props


def assemble(folder,src,build,meta,properties,args):
    bundle = folder / application_name(args)
    contents = bundle / "Contents"
    resources = contents / "Resources"
    for item in (resources,contents / "Frameworks",contents / "MacOS"):
        item.mkdir(parents=True)
    (contents / "Info.plist").write_bytes(plistlib.dumps(properties))
    for source in meta["files"]:
        name = resource(source)
        if name:
            destination = resources / name
            destination.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(src / source,destination)
            check(sha(destination.read_bytes()) == meta["files"][source], "Повреждён ресурс "+name)
    binary = contents / "MacOS" / BINARY
    shutil.copy2(build / BINARY,binary)
    binary.chmod(0o755)
    run("xcrun","lipo",binary,"-verify_arch",platform.machine())
    for name,source in frameworks(build,binary).items():
        target = contents / "Frameworks" / name
        run("ditto",source,target)
        # Sign only executable bundles, leaf first, never use --deep to sign.
        nested = [p for p in target.rglob("*") if p.suffix in (".app",".xpc",".framework") and not p.is_symlink()]
        for code in sorted(nested,key=lambda p:-len(p.parts)):
            codesign(code,args.identity)
        codesign(target,args.identity)
    paths = output("xcrun","otool","-l",binary)
    if "path @executable_path/../Frameworks " not in paths:
        run("xcrun","install_name_tool","-add_rpath","@executable_path/../Frameworks",binary)
    entitlements = ENTITLEMENTS.copy()
    if args.profile:
        check(args.identity != "-" and args.domain, "Укажите подпись и домен для ключей доступа")
        profile = Path(args.profile).expanduser().resolve(strict=True)
        domain = args.domain.lower()
        check(re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}",domain) and ".." not in domain,"Проверьте домен")
        data = plistlib.loads(subprocess.check_output(["security","cms","-D","-i",str(profile)]))
        team = data["TeamIdentifier"][0]
        domain_key = "com.apple.developer.associated-domains"
        app_key = "com.apple.application-identifier"
        app_id = team + "." + properties["CFBundleIdentifier"]
        check(data["Entitlements"].get(app_key) == app_id and domain_key in data["Entitlements"],
              "Профиль не разрешает Associated Domains для этого приложения")
        entitlements.update({app_key:app_id,"com.apple.developer.team-identifier":team,
                             domain_key:["webcredentials:"+domain]})
        shutil.copyfile(profile, contents / "embedded.provisionprofile")
    entitlements_path = folder / "native.entitlements"
    entitlements_path.write_bytes(plistlib.dumps(entitlements))
    codesign(bundle,args.identity,entitlements_path)
    verify(bundle,properties["CFBundleIdentifier"])
    return bundle


def application_name(args):
    return "Такт Native Review.app" if args.private_review else NAME


def is_running():
    result = subprocess.run(["pgrep","-x",BINARY],stdout=subprocess.DEVNULL)
    check(result.returncode in (0,1), "Не удалось проверить открытые окна")
    return result.returncode == 0


def swap(source,current,store,identifier):
    # current and store must lie on the same volume. Restore even when
    # post-install verification fails. Preserve the candidate for diagnosis.
    verify(source,identifier)
    check(not is_running(),"Закройте Такт Native через ⌘Q и повторите команду. Сборка сохранена.")
    previous = None
    if current.exists() or current.is_symlink():
        verify(current,identifier)
        previous = Path(tempfile.mkdtemp(prefix="previous-",dir=store)) / current.name
        os.rename(current,previous)
    try:
        os.rename(source,current)
        verify(current,identifier)
    except BaseException:
        if current.exists() and not source.exists():
            os.rename(current,source)
        if previous and not current.exists():
            os.rename(previous,current)
        raise
    if previous:
        print("Предыдущая версия сохранена",previous)
    print("Готово",current)


def install(source,meta,args,props):
    check(platform.system() == "Darwin" and platform.machine() in ("arm64","x86_64"),
          "Запустите на Mac с macOS 14 или новее")
    check(int(platform.mac_ver()[0].split(".")[0]) >= 14, "Нужна macOS 14 или новее")
    name = application_name(args)
    apps = Path.home() / "Applications"
    store = apps / (".takt-native-review" if args.private_review else ".takt-native")
    store.mkdir(parents=True,exist_ok=True,mode=0o700)
    check(not store.is_symlink(),"Неожиданная ссылка вместо папки установки")
    current = apps / name
    lock = (store / "install.lock").open("ab")
    with lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Другая сборка уже выполняется")
        identifier = props["CFBundleIdentifier"]
        if args.rollback:
            candidates = [p / name for p in store.glob("previous-*")
                          if not p.is_symlink() and (p / name).is_dir()]
            check(candidates,"Предыдущих версий пока нет")
            swap(max(candidates,key=lambda p:p.parent.stat().st_mtime_ns),current,store,identifier)
            return
        if current.exists() and not args.build_only:
            installed = verify(current,identifier)
            check(int(installed["CFBundleVersion"]) <= int(props["CFBundleVersion"]),
                  "Версия на Mac новее. Для возврата используйте --rollback.")
            # A signed distribution channel must not accidentally switch back
            # to an unsigned local build with another Keychain identity.
            signing = subprocess.check_output(["codesign","-dv","--verbose=4",str(current)],stderr=subprocess.STDOUT)
            if b"Authority=Developer ID Application" in signing:
                check(args.identity != "-", "Повторите обновление с прежней подписью Developer ID")
            if "SUPublicEDKey" in installed:
                check(installed["SUPublicEDKey"] == props.get("SUPublicEDKey"), "Изменение ключа обновлений не разрешено")
        sdk = output("xcrun","--sdk","macosx","--show-sdk-version")
        check(int(sdk.split(".")[0]) >= 14,"Нужен SDK macOS 14 или новее")
        swift = output("xcrun","--find","swift")
        print(output(swift,"--version"),"· SDK",sdk,flush=True)
        cache = Path.home() / "Library/Caches/Takt-native" / (platform.machine()+("-review" if args.private_review else ""))
        cache.mkdir(mode=0o700,parents=True,exist_ok=True)
        disk = shutil.disk_usage(cache).free / (1024**3)
        print(f"Свободно {disk:.2f} ГиБ. Состояние установленных приложений не меняется до проверки.",flush=True)
        check(disk >= (3.5 if args.private_review else 1.25), "Недостаточно места для подготовки сборки")
        src = unpack(source,meta,cache)
        print("Исходники",src,flush=True)
        env = {k:v for k,v in os.environ.items() if k in
               ("HOME","USER","LOGNAME","TMPDIR","PATH","LANG","LC_ALL","DEVELOPER_DIR",
                "RUSTUP_HOME","CARGO_HOME","TOOLCHAINS","SDKROOT","TERM")}
        flags = ["--package-path",src / SWIFT,"--scratch-path",cache / "swiftpm","-j",str(args.jobs)]
        if args.private_review:
            cargo = shutil.which("cargo") or str(Path.home() / ".cargo/bin/cargo")
            check(Path(cargo).is_file(),"Для необязательного режима --private-review нужен Rust 1.91 или новее")
            env["TAKT_PRIVATE_REVIEW"] = "1"
            env["CARGO_TARGET_DIR"] = str(cache / "rust")
            env["CARGO_BUILD_JOBS"] = str(args.jobs)
            # Never link the isolated in-process integration test relay.
            run(cargo,"build","--locked","--release","--manifest-path",src / RUST / "Cargo.toml",env=env)
            flags += ["-Xlinker","-L"+str(cache / "rust/release")]
        run(swift,"test",*flags,env=env)
        if args.private_review:
            run(swift,"build",*flags,"--product","TaktContract",env=env)
            debug = Path(output(swift,"build",*flags,"--show-bin-path",env=env))
            run(debug / "TaktContract","--private",env=env)
        release = [*flags,"-c","release","-Xlinker","-rpath","-Xlinker","@executable_path/../Frameworks"]
        run(swift,"build",*release,"--product",BINARY,env=env)
        build = Path(output(swift,"build",*release,"--show-bin-path",env=env))
        candidate = Path(tempfile.mkdtemp(prefix="candidate-",dir=store))
        bundle = assemble(candidate,src,build,meta,props,args)
        if args.build_only:
            print("Проверенная сборка",bundle)
        else:
            swap(bundle,current,store,identifier)


def options(argv):
    parser = argparse.ArgumentParser(description="Такт Native · сборка и обновление на Mac без публикации")
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument("--inspect",action="store_true",help="Проверить содержимое без сборки")
    commands.add_argument("--build-only",action="store_true",help="Собрать и проверить без замены приложения")
    commands.add_argument("--rollback",action="store_true",help="Вернуть последнюю сохранённую сборку")
    commands.add_argument("--extract-to",type=Path,metavar="DIR",help="Только распаковать исходники в новую папку")
    parser.add_argument("--private-review",action="store_true",help="Изолированная сборка с тестовой поддержкой OpenMLS")
    parser.add_argument("--identity",default="-",metavar="NAME",help="Идентификатор Developer ID Application для codesign")
    parser.add_argument("--profile",metavar="FILE",help="Профиль Associated Domains")
    parser.add_argument("--domain",metavar="HOST",help="Подтверждённый домен ключей доступа")
    parser.add_argument("--feed",metavar="URL",help="Публичная HTTPS-лента Sparkle")
    parser.add_argument("--public-key",metavar="BASE64",help="Публичный Ed25519-ключ ленты")
    parser.add_argument("--build-number",type=int,metavar="N")
    parser.add_argument("--jobs",type=int,choices=range(1,9),default=3)
    args = parser.parse_args(argv)
    check(bool(args.profile) == bool(args.domain),"Для ключей входа укажите домен и профиль вместе")
    check(args.build_number is None or 0 < args.build_number <= 999999999,"Проверьте номер сборки")
    return args


def main():
    if not zipfile.is_zipfile(sys.argv[0]):
        parser = argparse.ArgumentParser(description="Pack a verified, tracked source tree")
        parser.add_argument("output",type=Path)
        pack(parser.parse_args().output)
        return
    check(sys.version_info >= (3,9),"Нужен Python 3.9 или новее")
    args = options(sys.argv[1:])
    with zipfile.ZipFile(sys.argv[0]) as source:
        meta = inspect(source)
        props = info(meta,args)
        print("Такт Native",meta["version"],meta["commit"][:12],len(meta["files"]),"файлов · проверены",flush=True)
        if args.inspect:
            print("Сборка и установка не выполнялись.")
        elif args.extract_to:
            dest = args.extract_to.expanduser().absolute()
            check(not dest.exists() and not dest.is_symlink(),"Укажите новую папку")
            dest.parent.mkdir(parents=True,exist_ok=True)
            files = unpack(source,meta,dest.parent)
            os.rename(files,dest)
            print("Исходники",dest)
        else:
            install(source,meta,args,props)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as failure:
        raise SystemExit("Команда остановлена · "+Path(failure.cmd[0]).name+" · код "+str(failure.returncode))
    except (OSError,ValueError,KeyError,zipfile.BadZipFile) as failure:
        raise SystemExit(str(failure))
