#!/usr/bin/env python3
"""在部署锁内预览或清理 FlyReq 历史镜像，通过命令行接收目录与保留策略。"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

REGISTRY = os.environ.get(
    "FLYREQ_IMAGE_REPOSITORY", "ghcr.io/lgwtonylgw/flyreq-image-studio"
)
BACKUP_TAG = re.compile(r"^flyreq-image-studio-local-rollback:(\d{8}T\d{6}Z)-\d+$")
BUILD_TAG = re.compile(
    rf"^{re.escape(REGISTRY)}:sha-[0-9a-f]{{12}}-(?:amd64|arm64)-r\d+-a\d+$"
)
DIGEST = re.compile(rf"^{re.escape(REGISTRY)}@sha256:[0-9a-f]{{64}}$")


@dataclass(frozen=True)
class Image:
    """保存 Docker 镜像 ID、全部引用和保留时间，供清理计划与删除校验使用。"""

    image_id: str
    references: tuple[str, ...]
    retained_at: datetime | None

    @property
    def local_digest_aliases(self) -> set[str]:
        """根据当前镜像 ID 返回 containerd 为本地回滚标签生成的摘要别名集合。"""
        return {f"flyreq-image-studio-local-rollback@{self.image_id}"}

    @property
    def owned(self) -> bool:
        """根据当前镜像全部引用返回是否可清理，带其他用途标签的镜像受保护。"""
        local_digests = self.local_digest_aliases
        return any(owned_reference(ref) for ref in self.references) and all(
            owned_reference(ref) or ref in local_digests for ref in self.references
        )


def owned_reference(reference: str) -> bool:
    """接收镜像引用，返回是否属于本部署的构建、摘要或本地回滚引用。"""
    return bool(
        BACKUP_TAG.fullmatch(reference)
        or BUILD_TAG.fullmatch(reference)
        or DIGEST.fullmatch(reference)
    )


def image_from_record(record: dict) -> Image:
    """将 Docker inspect 记录转为镜像信息，时间无效时返回受保护的未知时间。"""
    references = tuple(
        dict.fromkeys((record.get("RepoTags") or []) + (record.get("RepoDigests") or []))
    )
    retained_at = None
    try:
        created = record["Created"].replace("Z", "+00:00")
        created = re.sub(r"(\.\d{6})\d+", r"\1", created)
        retained_at = datetime.fromisoformat(created)
        if retained_at.tzinfo is None:
            retained_at = None
        else:
            for reference in references:
                match = BACKUP_TAG.fullmatch(reference)
                if match:
                    backup_time = datetime.strptime(
                        match.group(1), "%Y%m%dT%H%M%SZ"
                    ).replace(tzinfo=timezone.utc)
                    retained_at = max(retained_at, backup_time)
    except (KeyError, TypeError, ValueError):
        # 日期无法确认时保留镜像，避免将异常值解释为过期。
        retained_at = None
    return Image(record["Id"], references, retained_at)


def docker(*arguments: str) -> str:
    """执行输入的 Docker 参数并返回标准输出，执行失败时抛出异常中止清理。"""
    result = subprocess.run(
        ["docker", *arguments], capture_output=True, text=True, check=False
    )
    if result.returncode:
        raise RuntimeError(f"docker {' '.join(arguments)}: {result.stderr.strip()}")
    return result.stdout


def inspect_image(reference: str) -> dict | None:
    """查询输入引用并返回镜像记录，引用缺失时返回空值，其他错误抛出异常。"""
    result = subprocess.run(
        ["docker", "image", "inspect", reference],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        if "no such image" in result.stderr.lower() or "no such object" in result.stderr.lower():
            return None
        raise RuntimeError(f"Cannot inspect image {reference}: {result.stderr.strip()}")
    records = json.loads(result.stdout)
    if len(records) != 1:
        raise RuntimeError(f"Unexpected image inspection result for {reference}")
    return records[0]


def protected_images(app_dir: Path) -> tuple[str, dict[str, str]]:
    """验证输入的部署目录，返回当前镜像 ID 和全部容器及健康记录保护的镜像。"""
    records = json.loads(docker("container", "inspect", "flyreq-image-studio"))
    container = records[0]
    labels = container["Config"].get("Labels") or {}
    original_dir = labels.get("com.docker.compose.project.working_dir")
    if (
        labels.get("com.docker.compose.service") != "flyreq-image-studio"
        or not original_dir
        or Path(original_dir).resolve() != app_dir
    ):
        raise RuntimeError("Run cleanup from the original FlyReq Compose directory.")
    current = container["Image"]
    protected = {current: "current application"}
    container_ids = docker("ps", "-aq").split()
    if container_ids:
        for image_id in docker(
            "container", "inspect", "--format", "{{.Image}}", *container_ids
        ).split():
            protected[image_id] = "referenced by a running or stopped container"

    # 兼容已有的一行双摘要状态，最近健康版本与上一健康版本均须保留。
    state_file = app_dir / ".release" / "images"
    if state_file.exists():
        references = state_file.read_text(encoding="utf-8").split()
        if not 1 <= len(references) <= 2:
            raise RuntimeError("Invalid healthy image state; cleanup stopped.")
        for reference in references:
            if not DIGEST.fullmatch(reference):
                raise RuntimeError("Invalid healthy image reference; cleanup stopped.")
            release = inspect_image(reference)
            if release is None:
                raise RuntimeError("Saved healthy image is missing; cleanup stopped.")
            protected.setdefault(release["Id"], "saved healthy or rollback image")
    return current, protected


def cleanup_plan(
    images: list[Image],
    current: str,
    protected: dict[str, str],
    now: datetime,
    keep: int,
    min_age_days: int,
) -> list[tuple[Image, str]]:
    """根据镜像、保护集合、时间和保留策略返回各镜像的保留或删除原因。"""
    # 同一镜像的多个标签只占一个历史名额，当前镜像额外保留。
    unique = {image.image_id: image for image in images}
    history = sorted(
        (
            image
            for image in unique.values()
            if image.owned and image.retained_at is not None and image.image_id != current
        ),
        key=lambda image: (image.retained_at, image.image_id),
        reverse=True,
    )
    newest = {image.image_id for image in history[:keep]}
    cutoff = now - timedelta(days=min_age_days)
    plan = []
    for image in unique.values():
        if not image.owned:
            continue
        if image.image_id == current:
            reason = "current application"
        elif image.image_id in protected:
            reason = protected[image.image_id]
        elif image.retained_at is None:
            reason = "unknown retention time"
        elif image.image_id in newest:
            reason = f"among newest {keep} historical images"
        elif image.retained_at >= cutoff:
            reason = f"within {min_age_days} days"
        else:
            reason = "remove"
        plan.append((image, reason))
    return plan


def remove_image(
    planned: Image, app_dir: Path, min_age_days: int, now: datetime
) -> bool:
    """重新校验计划镜像、部署目录与保留期，安全删除成功返回真，保护变化返回假。"""
    # 删除前重新读取所有容器和健康记录，防止预览后发生引用变化。
    _, protected = protected_images(app_dir)
    record = inspect_image(planned.image_id)
    if record is None:
        return False
    image = image_from_record(record)
    local_digests = planned.local_digest_aliases
    allowed_references = set(planned.references) | local_digests
    if (
        image.image_id != planned.image_id
        or image.image_id in protected
        or not image.owned
        or set(image.references) - allowed_references
        or image.retained_at is None
        or image.retained_at >= now - timedelta(days=min_age_days)
    ):
        print(f"KEEP {image.image_id[:19]}: protection changed after preview")
        return False
    if docker("ps", "-aq", "--filter", f"ancestor={image.image_id}").strip():
        print(f"KEEP {image.image_id[:19]}: a container now uses this image")
        return False
    # 逐个删除引用，禁止强制删除，禁止递归清理无关的父镜像。
    for reference in image.references:
        remaining = inspect_image(image.image_id)
        if remaining is None:
            return True
        refreshed = image_from_record(remaining)
        if set(refreshed.references) - allowed_references:
            raise RuntimeError("Image gained another reference; stopped without forcing removal.")
        if reference not in refreshed.references:
            continue
        # containerd 可能列出无法单独查询的本地摘要别名。
        alias = inspect_image(reference)
        if alias is None:
            if reference in local_digests:
                continue
            raise RuntimeError("Image reference disappeared; cleanup stopped.")
        if alias["Id"] != image.image_id:
            raise RuntimeError("Image reference points to another image; cleanup stopped.")
        docker("image", "rm", "--no-prune", reference)
    remaining = inspect_image(image.image_id)
    if remaining is not None:
        refreshed = image_from_record(remaining)
        if set(refreshed.references) - local_digests:
            raise RuntimeError("Image still has other references; stopped without forcing removal.")
        docker("image", "rm", "--no-prune", image.image_id)
    return True


def main(argv: list[str] | None = None) -> int:
    """解析输入命令行参数，展示或执行清理计划，成功时返回零退出码。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-dir", type=Path, required=True)
    parser.add_argument("--keep", type=int, default=3)
    parser.add_argument("--min-age-days", type=int, default=7)
    parser.add_argument("--apply", action="store_true", help="Actually remove eligible local images.")
    args = parser.parse_args(argv)
    if args.keep < 1 or args.min_age_days < 1:
        parser.error("--keep and --min-age-days must both be at least 1")
    app_dir = args.app_dir.resolve()
    current, protected = protected_images(app_dir)
    image_ids = list(dict.fromkeys(docker("image", "ls", "-aq", "--no-trunc").split()))
    images = []
    for offset in range(0, len(image_ids), 100):
        records = json.loads(docker("image", "inspect", *image_ids[offset : offset + 100]))
        images.extend(image_from_record(record) for record in records)
    now = datetime.now(timezone.utc)
    plan = cleanup_plan(images, current, protected, now, args.keep, args.min_age_days)
    candidates = [image for image, reason in plan if reason == "remove"]
    print(
        f"Local image cleanup: keep={args.keep}, minimum age={args.min_age_days}d, "
        f"mode={'APPLY' if args.apply else 'PREVIEW'}"
    )
    for image, reason in plan:
        print(f"{'REMOVE' if reason == 'remove' else 'KEEP'} {image.image_id[:19]}: {reason}")
    if not args.apply:
        print(f"Preview only: {len(candidates)} image(s) eligible; nothing removed.")
        return 0
    removed = 0
    for image in candidates:
        if remove_image(image, app_dir, args.min_age_days, now):
            removed += 1
    print(f"Removed {removed} old local image(s).")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, ValueError, KeyError, IndexError) as error:
        print(f"Cleanup stopped: {error}", file=sys.stderr)
        sys.exit(1)
