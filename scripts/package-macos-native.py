#!/usr/bin/env python3
"""Create or run a source-only SwiftUI kit. Never publishes, signs a feed or modifies Tauri."""
import argparse
import base64
import fcntl
import hashlib
from itertools import chain
import json
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
from typing import NamedTuple
from urllib.parse import urlsplit
from xml.parsers.expat import ExpatError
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


THEME_ASSETS = {"static/fonts/onest/OFL.txt", "macOS/Resources/Onest.ttf",
                "static/data/gaia-nearby-stars.csv", "static/images/cosmos-real-sky-fast.jpg",
                "static/images/cosmos-real-sky.jpg", "static/images/cosmos-real-sky-6000.webp",
                "static/images/wallpaper-akali.png", "static/images/wallpaper-ahri.png",
                "static/images/wallpaper-evelynn.png", "static/images/wallpaper-kaisa.png",
                "macOS/Resources/takt-symbols.png", "macOS/Resources/takt-symbols.json",
                "macOS/Resources/aurora-desktop.webp", "macOS/Resources/aurora-sky.webp",
                "macOS/Resources/aurora-forest.webp", "macOS/Resources/aurora-atlas.png",
                "macOS/Resources/aurora-stars.bin", "macOS/Resources/Aurora.metal"}


def include(name):
    if name in THEME_ASSETS:
        return True
    if name in {"macOS/Package.swift", "src-tauri/icons/icon.icns", "src-tauri/src/private_transport.rs",
                "static/packs/emoji.json"}:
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
                "macOS/Checks/Contract.swift", "macOS/Checks/OfflineContract.swift",
                "macOS/PrivateBridge/TaktPrivate.h",
                "src-tauri/src/private_transport.rs", RUST + "/Cargo.lock", "crypto/takt-mls/src/lib.rs",
                "src-tauri/icons/icon.icns",
                "static/packs/takt/catalog.json","static/packs/hots/catalog.json","static/packs/emoji.json"}
    required.update(THEME_ASSETS)
    required.update(f"macOS/Resources/{language}.lproj/{table}.strings"
                    for language in ("ru","en") for table in ("InfoPlist","Localizable"))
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
        "CFBundleLocalizations":["ru","en"],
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


class Verified(NamedTuple):
    properties: dict
    team: str
    code_hash: str


def signing_info(bundle,identifier):
    details = output("codesign","-dv","--verbose=4",bundle,stderr=subprocess.STDOUT)
    fields = {}
    for line in details.splitlines():
        key,sep,value = line.partition("=")
        if sep and key in ("Identifier","TeamIdentifier","CDHash","Signature"):
            check(key not in fields, "Неоднозначные сведения о подписи приложения")
            fields[key] = value.strip()
    check(fields.get("Identifier") == identifier,"Подпись относится к другому приложению")
    code_hash = fields.get("CDHash","")
    check(re.fullmatch(r"[0-9a-fA-F]{40,64}",code_hash),"Не удалось сверить подпись приложения")
    team = fields.get("TeamIdentifier","")
    if fields.get("Signature") == "adhoc":
        check(team in ("","not set"),"Некорректная локальная подпись")
        return "",code_hash
    check(re.fullmatch(r"[A-Z0-9]{10}",team),"Не удалось подтвердить команду разработчика")
    # Validate the signing chain and certificate extensions, not the visible
    # certificate name. A renewed Developer ID for the same team is valid.
    requirement = ('=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists '
                   'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists '
                   f'and certificate leaf[subject.OU] = "{team}" and identifier "{identifier}"')
    run("codesign","--verify","--strict","-R",requirement,bundle)
    return team,code_hash


def verify(bundle,identifier):
    check(not bundle.is_symlink() and bundle.is_dir(), "Проверьте папку приложения")
    run("codesign","--verify","--strict","--deep",bundle)
    team,code_hash = signing_info(bundle,identifier)
    props = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
    check(props["CFBundleIdentifier"] == identifier and props["CFBundleExecutable"] == BINARY,
          "Найдено другое приложение, замена отменена")
    check(re.fullmatch(r"[1-9][0-9]{0,8}",props["CFBundleVersion"]) and
          re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",props["CFBundleShortVersionString"]),
          "Проверьте версию установленного приложения")
    if "SUFeedURL" in props or "SUPublicEDKey" in props:
        check(team,"Для автоматических обновлений требуется Developer ID")
        updater(props.get("SUFeedURL"),props.get("SUPublicEDKey"),team,identifier.endswith(".review"))
    return Verified(props,team,code_hash)


def compatible(installed,properties,team,rollback=False):
    old = installed.properties
    if installed.team:
        check(team == installed.team, "Нужна подпись Developer ID той же команды Apple")
    if "SUPublicEDKey" in old:
        check(old["SUPublicEDKey"] == properties.get("SUPublicEDKey"),
              "Смена или отключение ключа обновлений не разрешены")
    if not rollback:
        def version(data):
            return tuple(map(int,data["CFBundleShortVersionString"].split(".")))
        check(int(old["CFBundleVersion"]) <= int(properties["CFBundleVersion"])
              and version(old) <= version(properties),
              "Версия на Mac новее. Для возврата используйте --rollback.")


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
    signed = verify(bundle,properties["CFBundleIdentifier"])
    check(signed.properties == properties,"Сведения о сборке изменились")
    check(bool(signed.team) == (args.identity != "-"),"Неожиданный способ подписи приложения")
    if args.profile:
        check(signed.team == team,"Подпись и профиль принадлежат разным командам Apple")
    return bundle


def application_name(args):
    return "Такт Native Review.app" if args.private_review else NAME


def launch_hint(bundle):
    # A command copied from a redacted build log must still resolve the user's home.
    try:
        relative = bundle.relative_to(Path.home())
    except ValueError:
        target = shlex.quote(str(bundle))
    else:
        target = '"$HOME"/' + shlex.quote(str(relative))
    print("Чтобы открыть приложение, выполните в Терминале")
    print("open",target)


def is_running():
    result = subprocess.run(["pgrep","-x",BINARY],stdout=subprocess.DEVNULL)
    check(result.returncode in (0,1), "Не удалось проверить открытые окна")
    return result.returncode == 0


def swap(source,current,store,identifier,rollback=False,expected=None):
    # current and store must lie on the same volume. Restore even when
    # post-install verification fails. Preserve the candidate for diagnosis.
    candidate = verify(source,identifier)
    check(expected is None or candidate == expected,"Проверенная сборка изменилась")
    check(not is_running(),"Закройте Такт Native через ⌘Q и повторите команду. Сборка сохранена.")
    previous = None
    if current.exists() or current.is_symlink():
        check(not source.samefile(current),"Сборка уже установлена")
        installed = verify(current,identifier)
        compatible(installed,candidate.properties,candidate.team,rollback)
        previous = Path(tempfile.mkdtemp(prefix="previous-",dir=store)) / current.name
        os.rename(current,previous)
    try:
        os.rename(source,current)
        check(verify(current,identifier) == candidate, "Подпись приложения изменилась при переносе")
    except BaseException:
        if current.exists() and not source.exists():
            os.rename(current,source)
        if previous and not current.exists():
            os.rename(previous,current)
        raise
    if previous:
        print("Предыдущая версия сохранена",previous)
    print("Готово",current)
    launch_hint(current)


def private_folder(folder):
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    check(not folder.is_symlink() and folder.is_dir() and folder.stat().st_uid == os.getuid()
          and not folder.stat().st_mode & 0o022,
          "Папка сборки должна принадлежать вам, без ссылки и записи для других пользователей")


def build_receipt(meta,signed):
    manifest = json.dumps(meta,sort_keys=True,separators=(",",":")).encode("utf-8")
    return {"source":meta["commit"],"code":signed.code_hash,"team":signed.team,
            "arch":platform.machine(),"manifest":sha(manifest)}


def record_build(folder,bundle,meta,identifier):
    receipt = build_receipt(meta,verify(bundle,identifier))
    # Publish a complete receipt in one operation, keeping the previous
    # exclusive-create behaviour. Interrupted temporary files are never read.
    descriptor,temporary = tempfile.mkstemp(dir=folder,prefix=".checked-")
    try:
        with os.fdopen(descriptor,"w",encoding="utf-8") as handle:
            json.dump(receipt,handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.link(temporary,folder / "checked.json")
    finally:
        os.unlink(temporary)


def check_local_files(bundle,receipt):
    """Only an owned candidate in the normal channel can be returned for launch."""
    apps = Path.home() / "Applications"
    store = apps / ".takt-native"
    folder = bundle.parent
    check(folder.parent == store and bundle.name == NAME and bundle.resolve(strict=True) == bundle
          and re.fullmatch(r"candidate-[A-Za-z0-9_-]+",folder.name),"Проверьте путь сборки")
    contents = bundle / "Contents"
    frameworks_dir = contents / "Frameworks"
    for path in chain((apps,store,folder,receipt,bundle),bundle.rglob("*")):
        attrs = path.lstat()
        check(attrs.st_uid == os.getuid(),"Проверьте владельца сборки")
        if stat.S_ISLNK(attrs.st_mode):
            # Frameworks use relative links such as Versions/Current.
            check(path != frameworks_dir and path.is_relative_to(frameworks_dir)
                  and path.resolve(strict=True).is_relative_to(frameworks_dir),"Проверьте ссылки библиотек")
        else:
            check(not attrs.st_mode & 0o022 and (stat.S_ISDIR(attrs.st_mode) or
                  (stat.S_ISREG(attrs.st_mode) and attrs.st_nlink == 1)),"Проверьте права на файлы сборки")
    check(not (contents / "embedded.provisionprofile").exists(),"Для этого профиля нужна отдельная сборка")


def check_local_contents(bundle,meta):
    contents = bundle / "Contents"
    binary = contents / "MacOS" / BINARY
    check(binary.is_file() and os.access(binary,os.X_OK) and
          output("xcrun","lipo","-archs",binary).split() == [platform.machine()],"Проверьте архитектуру приложения")
    resources = contents / "Resources"
    expected = {resource(name):digest for name,digest in meta["files"].items() if resource(name)}
    actual = {item.relative_to(resources).as_posix():item for item in resources.rglob("*") if item.is_file()}
    check(actual.keys() == expected.keys() and all(
          path.stat().st_size <= MAXIMUM and sha(path.read_bytes()) == expected[name]
          for name,path in actual.items()),"Содержимое приложения отличается от комплекта")


def checked_build(store,current,meta,identifier,*,local_props=None):
    # Reuse only the user's checked local build from this kit and this channel.
    # Receipts select a code hash, never a path supplied by the receipt.
    candidates = []
    for folder in store.glob("candidate-*"):
        receipt = folder / "checked.json"
        bundle = folder / current.name
        if folder.is_symlink() or not folder.is_dir() or receipt.is_symlink() or not receipt.is_file():
            continue
        if not bundle.is_dir() or bundle.is_symlink():
            continue
        candidates.append((receipt.stat().st_mtime_ns,bundle,receipt))
    # Older kits could leave a truncated receipt. A subsequent successful
    # check supersedes it. Never fall back past a damaged newer receipt or a
    # failed verification of the selected application.
    damaged = "Запись о проверенной сборке повреждена. Повторите --build-only"
    for _,bundle,receipt in sorted(candidates,key=lambda item:item[0],reverse=True):
        check(receipt.stat().st_size <= 2048,damaged)
        try:
            record = json.loads(receipt.read_text(encoding="utf-8"))
        except (UnicodeDecodeError,json.JSONDecodeError):
            raise SystemExit(damaged) from None
        check(isinstance(record,dict) and all(isinstance(record.get(key),str)
              for key in ("source","code","team")),damaged)
        check(re.fullmatch(r"[a-f0-9]{40}",record["source"]),damaged)
        if record["source"] == meta["commit"]:
            break
    else:
        raise SystemExit("Для этой версии сначала выполните --build-only")
    if local_props is not None:
        check_local_files(bundle,receipt)
    signed = verify(bundle,identifier)
    check(signed.properties.get("TaktSource") == meta["commit"]
          and signed.properties["CFBundleShortVersionString"] == meta["version"]
          and signed.code_hash == record["code"] and signed.team == record["team"],
          "Подпись или источник проверенного приложения изменились")
    if local_props is not None:
        check(not signed.team and signed.properties == local_props and record == build_receipt(meta,signed),
              "Для этого комплекта требуется другая локальная сборка")
        check_local_contents(bundle,meta)
    return bundle,signed


def install_built(store,current,meta,identifier):
    bundle,signed = checked_build(store,current,meta,identifier)
    swap(bundle,current,store,identifier,expected=signed)



def has_xctest(swift, env):
    # Full Xcode must always run XCTest. Only the stand-alone macOS toolchain
    # can legitimately have an SDK and SwiftUI, but no test framework.
    tools = Path("/Library/Developer/CommandLineTools")
    if not Path(swift).is_relative_to(tools):
        return True
    search = []
    for path in (tools / "Library/Developer/Frameworks", tools / "Developer/Library/Frameworks"):
        if path.is_dir():
            search.extend(("-F", path))
    probe = '#if canImport(XCTest)\nprint("available")\n#else\nprint("missing")\n#endif'
    status = output(swift, *search, "-e", probe, env=env)
    check(status in ("available", "missing"), "Не удалось проверить наличие XCTest")
    return status == "available"


def check_native_core(swift, flags, args, env):
    available = has_xctest(swift, env)
    if available:
        run(swift, "test", *flags, env=env)
    else:
        check(args.identity == "-", "Для выпуска с Developer ID нужен полный Xcode с XCTest")
        print("В Command Line Tools нет XCTest. Для локальной сборки выполняю автономную проверку Такта.",
              flush=True)
    if not available or args.private_review:
        run(swift, "build", *flags, "--product", "TaktContract", env=env)
        binary = Path(output(swift, "build", *flags, "--show-bin-path", env=env)) / "TaktContract"
        if not available:
            run(binary, "--offline", env=env)
        if args.private_review:
            run(binary, "--private", env=env)


def show_build(bundle,args):
    print("Проверенная сборка",bundle)
    launch_hint(bundle)
    flags = "--build-only --reuse-built" if args.reuse_built else "--build-only"
    print("Для установки повторите команду с --install-built вместо",flags)


def install(source,meta,args,props):
    check(platform.system() == "Darwin" and platform.machine() in ("arm64","x86_64"),
          "Запустите на Mac с macOS 14 или новее")
    check(int(platform.mac_ver()[0].split(".")[0]) >= 14, "Нужна macOS 14 или новее")
    name = application_name(args)
    apps = Path.home() / "Applications"
    store = apps / (".takt-native-review" if args.private_review else ".takt-native")
    private_folder(store)
    current = apps / name
    descriptor = os.open(store / "install.lock", os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor,"wb") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Другая сборка уже выполняется")
        identifier = props["CFBundleIdentifier"]
        if args.install_built:
            install_built(store,current,meta,identifier)
            return
        if args.rollback:
            candidates = [p / name for p in store.glob("previous-*")
                          if not p.is_symlink() and (p / name).is_dir()]
            check(candidates,"Предыдущих версий пока нет")
            swap(max(candidates,key=lambda p:p.parent.stat().st_mtime_ns),current,store,identifier,rollback=True)
            return
        if args.reuse_built:
            try:
                bundle,_ = checked_build(store,current,meta,identifier,local_props=props)
            except (SystemExit,OSError,ValueError,TypeError,LookupError,RuntimeError,ExpatError,
                    subprocess.CalledProcessError):
                print("Подходящая сборка не найдена. Собираю заново.",flush=True)
            else:
                show_build(bundle,args)
                return
        if (current.exists() or current.is_symlink()) and not args.build_only:
            installed = verify(current,identifier)
            # Check intended channel before the expensive build. swap() also
            # verifies the actual team and channel after signing and on rollback.
            compatible(installed,props,installed.team if args.identity != "-" else "")
        sdk = output("xcrun","--sdk","macosx","--show-sdk-version")
        check(int(sdk.split(".")[0]) >= 14,"Нужен SDK macOS 14 или новее")
        swift = output("xcrun","--find","swift")
        print(output(swift,"--version"),"· SDK",sdk,flush=True)
        cache = Path.home() / "Library/Caches/Takt-native" / (platform.machine()+("-review" if args.private_review else ""))
        private_folder(cache.parent)
        private_folder(cache)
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
        check_native_core(swift, flags, args, env)
        release = [*flags,"-c","release","-Xlinker","-rpath","-Xlinker","@executable_path/../Frameworks"]
        run(swift,"build",*release,"--product",BINARY,env=env)
        build = Path(output(swift,"build",*release,"--show-bin-path",env=env))
        candidate = Path(tempfile.mkdtemp(prefix="candidate-",dir=store))
        bundle = assemble(candidate,src,build,meta,props,args)
        if args.build_only:
            record_build(candidate,bundle,meta,identifier)
            show_build(bundle,args)
        else:
            swap(bundle,current,store,identifier)


def options(argv):
    parser = argparse.ArgumentParser(description="Такт Native · сборка и обновление на Mac без публикации")
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument("--inspect",action="store_true",help="Проверить содержимое без сборки")
    commands.add_argument("--build-only",action="store_true",help="Собрать и проверить без замены приложения")
    commands.add_argument("--install-built",action="store_true",help="Установить проверенный результат --build-only из этого комплекта")
    commands.add_argument("--rollback",action="store_true",help="Вернуть последнюю сохранённую сборку")
    commands.add_argument("--extract-to",type=Path,metavar="DIR",help="Только распаковать исходники в новую папку")
    parser.add_argument("--reuse-built",action="store_true",help="С --build-only повторно проверить и использовать готовую локальную сборку")
    parser.add_argument("--private-review",action="store_true",help="Изолированная сборка с тестовой поддержкой OpenMLS")
    parser.add_argument("--identity",default="-",metavar="NAME",help="Идентификатор Developer ID Application для codesign")
    parser.add_argument("--profile",metavar="FILE",help="Профиль Associated Domains")
    parser.add_argument("--domain",metavar="HOST",help="Подтверждённый домен ключей доступа")
    parser.add_argument("--feed",metavar="URL",help="Публичная HTTPS-лента Sparkle")
    parser.add_argument("--public-key",metavar="BASE64",help="Публичный Ed25519-ключ ленты")
    parser.add_argument("--build-number",type=int,metavar="N")
    parser.add_argument("--jobs",type=int,choices=range(1,9),default=3)
    args = parser.parse_args(argv)
    if args.reuse_built:
        check(args.build_only and not args.private_review and args.identity == "-" and
              all(value is None for value in (args.feed,args.public_key,args.profile,args.domain,args.build_number)),
              "--reuse-built доступен только с обычной локальной сборкой --build-only")
    if args.install_built or args.rollback:
        check(not any([args.identity != "-",args.feed,args.public_key,args.profile,args.domain,args.build_number]),
              "Для готовой сборки параметры подписания и версии не применяются")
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
