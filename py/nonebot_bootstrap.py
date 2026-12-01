"""NoneBot bootstrap generated for 星枢 Aurora Hub.

This file intentionally lives outside the NoneBot project so the user's
repository is never modified. It mirrors what `nb run` does for a project
configured through pyproject.toml.
"""

import os
import sys


def main() -> None:
    base = os.environ.get("AURORA_NONEBOT_DIR") or os.getcwd()
    os.chdir(base)
    if base not in sys.path:
        sys.path.insert(0, base)

    print(f"\n[星枢] NoneBot 工作目录: {base}", flush=True)
    print("[星枢] 正在初始化 NoneBot ...", flush=True)

    try:
        import nonebot
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"[星枢] 无法导入 nonebot: {exc}", flush=True)
        raise SystemExit(1)

    nonebot.init()
    driver = nonebot.get_driver()

    try:
        from nonebot.adapters.onebot.v11 import Adapter as OneBotV11Adapter

        driver.register_adapter(OneBotV11Adapter)
        print("[星枢] OneBot V11 适配器已注册", flush=True)
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"[星枢] OneBot V11 适配器注册失败: {exc}", flush=True)

    try:
        nonebot.load_builtin_plugins("echo")
    except Exception as exc:  # pragma: no cover
        print(f"[星枢] 内置插件加载失败: {exc}", flush=True)

    try:
        nonebot.load_from_toml("pyproject.toml")
        print("[星枢] pyproject.toml 中的插件已加载", flush=True)
    except Exception as exc:  # pragma: no cover
        print(f"[星枢] 插件加载失败: {exc}", flush=True)

    try:
        nonebot.run()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
