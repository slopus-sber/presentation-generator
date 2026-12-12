"""Файловое хранилище: S3 API (RustFS).

Оба сервиса работают с файлами только через этот модуль.
"""

import os
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

import aioboto3
from aiobotocore.config import AioConfig
from botocore.exceptions import ClientError

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from types_aiobotocore_s3 import S3Client
    from types_aiobotocore_s3.type_defs import ObjectIdentifierTypeDef


class Storage:
    """Объекты в одном бакете S3."""

    def __init__(
        self,
        endpoint: str,
        access_key: str,
        secret_key: str,
        bucket: str,
        region: str = "us-east-1",
    ) -> None:
        """Сессия S3 с подписью v4 и адресацией по пути (как требует RustFS)."""
        self.endpoint = endpoint
        self.bucket = bucket
        self._session = aioboto3.Session(
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            region_name=region,
        )
        self._config = AioConfig(
            signature_version="s3v4", s3={"addressing_style": "path"}
        )

    @classmethod
    def from_env(cls) -> "Storage":
        """Хранилище по переменным окружения S3_*."""
        return cls(
            endpoint=os.environ.get("S3_ENDPOINT", "http://localhost:9000"),
            access_key=os.environ.get("S3_ACCESS_KEY", "rustfsadmin"),
            secret_key=os.environ.get("S3_SECRET_KEY", "rustfsadmin"),
            bucket=os.environ.get("S3_BUCKET", "presentations"),
        )

    @asynccontextmanager
    async def _client(self) -> "AsyncIterator[S3Client]":
        """Клиент S3 на время блока with."""
        async with self._session.client(
            "s3", endpoint_url=self.endpoint, config=self._config
        ) as client:
            yield client

    async def ensure_bucket(self) -> None:
        """Создаёт бакет, если его нет."""
        async with self._client() as s3:
            try:
                await s3.head_bucket(Bucket=self.bucket)
            except ClientError:
                await s3.create_bucket(Bucket=self.bucket)

    async def put(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> None:
        """Записывает объект."""
        async with self._client() as s3:
            await s3.put_object(
                Bucket=self.bucket, Key=key, Body=data, ContentType=content_type
            )

    async def get(self, key: str) -> bytes:
        """Содержимое объекта."""
        async with self._client() as s3:
            obj = await s3.get_object(Bucket=self.bucket, Key=key)
            async with obj["Body"] as body:
                data: bytes = await body.read()
                return data

    async def exists(self, key: str) -> bool:
        """Есть ли объект с таким ключом."""
        async with self._client() as s3:
            try:
                await s3.head_object(Bucket=self.bucket, Key=key)
            except ClientError:
                return False
            else:
                return True

    async def delete_prefix(self, prefix: str) -> None:
        """Удаляет все объекты с префиксом (файлы проекта)."""
        async with self._client() as s3:
            pages = s3.get_paginator("list_objects_v2").paginate(
                Bucket=self.bucket, Prefix=prefix
            )
            async for page in pages:
                keys: list[ObjectIdentifierTypeDef] = [
                    {"Key": o["Key"]} for o in page.get("Contents", [])
                ]
                if keys:
                    await s3.delete_objects(
                        Bucket=self.bucket, Delete={"Objects": keys}
                    )


PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
PDF_MIME = "application/pdf"


def export_suffix(fmt: str) -> str:
    """Версия экспорта с заметками на титульном и финальном слайдах."""
    return f".v2.{fmt}" if fmt in {"docx", "pptx"} else f".{fmt}"


# Форматы экспорта: MIME-тип файла для скачивания.
EXPORT_MIME = {
    "pptx": PPTX_MIME,
    "pdf": PDF_MIME,
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
