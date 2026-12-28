"""
개발/테스트용 FTP 서버 (pyftpdlib). 실제 운영용 아님!
  pip install pyftpdlib
  python test/ftp-server.py
  - 127.0.0.1:2121  UTF-8
  - 127.0.0.1:2122  EUC-KR (파일명이 EUC-KR 바이트로 오감)
  계정: test / 테스트pw
  다른 작업 폴더에서 이미 띄워 두었으면 RM_FTP_PORT=2473 처럼 첫 포트를 바꿔 띄운다 (시험도 같은 환경 변수로)
"""
import os
import threading
from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import FTPHandler
from pyftpdlib.ioloop import IOLoop
from pyftpdlib.servers import FTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("RM_FTP_PORT", 2121))


def run(port, enc, root):
    os.makedirs(root, exist_ok=True)
    auth = DummyAuthorizer()
    auth.add_user("test", "테스트pw", root, perm="elradfmwMT")
    handler = type("H%d" % port, (FTPHandler,), {})
    handler.authorizer = auth
    handler.encoding = enc
    handler.passive_ports = range(30000 + (port - 2121) * 100, 30100 + (port - 2121) * 100) if PORT == 2121 else None
    # 서버마다 이벤트 루프를 따로 (하나를 두 스레드가 같이 쓰면 응답이 뒤섞인다)
    srv = FTPServer(("127.0.0.1", port), handler, ioloop=IOLoop())
    print(f"FTP test server ({enc}) on 127.0.0.1:{port} root={root}", flush=True)
    srv.serve_forever()


threading.Thread(target=run, args=(PORT, "utf8", os.path.join(BASE, "ftp-utf8")), daemon=True).start()
run(PORT + 1, "euc-kr", os.path.join(BASE, "ftp-euckr"))
