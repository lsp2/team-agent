"""MinIO 对象存储：保存平台文档正文，元数据在 PostgreSQL。"""
from io import BytesIO

from minio import Minio


class ObjectStore:
    def __init__(self, endpoint: str, access_key: str, secret_key: str, bucket: str, secure: bool = False):
        self.endpoint = endpoint
        self.access_key = access_key
        self.secret_key = secret_key
        self.bucket = bucket
        self.secure = secure
        self.available = False
        self._client: Minio | None = None

    def connect(self) -> bool:
        if not (self.endpoint and self.access_key and self.secret_key):
            return False
        try:
            client = Minio(
                self.endpoint,
                access_key=self.access_key,
                secret_key=self.secret_key,
                secure=self.secure,
            )
            if not client.bucket_exists(self.bucket):
                client.make_bucket(self.bucket)
            self._client = client
            self.available = True
        except Exception as error:  # 网络、认证或桶权限问题都退化为不可用
            print(f"[storage] 初始化失败，文档正文不可读写：{error}", flush=True)
            self.available = False
        return self.available

    def put_text(self, key: str, content: str) -> int:
        if self._client is None:
            raise RuntimeError("对象存储未连接")
        payload = content.encode("utf-8")
        self._client.put_object(
            self.bucket,
            key,
            BytesIO(payload),
            len(payload),
            content_type="text/plain; charset=utf-8",
        )
        return len(payload)

    def get_text(self, key: str) -> str:
        if self._client is None:
            raise RuntimeError("对象存储未连接")
        response = self._client.get_object(self.bucket, key)
        try:
            return response.read().decode("utf-8")
        finally:
            response.close()
            response.release_conn()
