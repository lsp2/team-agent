"""Create an initial tenant administrator using an interactive password prompt."""

import argparse
from getpass import getpass
import os

from sqlalchemy.exc import IntegrityError

from ..db import Database
from .models import Tenant
from .service import create_tenant, create_user


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tenant", required=True)
    parser.add_argument("--tenant-name", required=True)
    parser.add_argument("--username", required=True)
    parser.add_argument("--display-name", required=True)
    args = parser.parse_args()
    url = os.environ.get("DATABASE_URL")
    if not url:
        parser.error("请先设置 DATABASE_URL")
    password = getpass("初始密码（至少 8 个字符）: ")
    if getpass("确认初始密码: ") != password:
        parser.error("两次输入的密码不一致")

    database = Database(url)
    if not database.connect():
        parser.exit(1, "无法连接身份数据库\n")

    try:
        with database.session() as session:
            if session.get(Tenant, args.tenant) is not None:
                parser.error("租户已存在，请使用身份管理操作")
            create_tenant(session, args.tenant, args.tenant_name)
            create_user(session, args.tenant, args.username, args.display_name, password, "admin")
            session.commit()
    except IntegrityError:
        parser.error("租户或用户已存在")
    except ValueError as error:
        parser.error(str(error))
    print(f"租户 {args.tenant} 的管理员账户已创建")


if __name__ == "__main__":
    main()
