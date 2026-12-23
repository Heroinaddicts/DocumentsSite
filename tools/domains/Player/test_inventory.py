"""Regression test for class-owned methods in the Foundation Clang inventory."""
import json
from pathlib import Path
import subprocess
import unittest

from inventory import foundation


class InventoryTest(unittest.TestCase):
    def test_qualified_definitions_keep_their_declaring_scope(self):
        source = b"""namespace Foundation {
            class Endpoint {
                int Hidden();
            public:
                int Start();
                int Start(int port);
            };
            struct Other { int Start(); };
            inline int Endpoint::Hidden() { return -1; }
            inline int Endpoint::Start(int port) { return port; }
            inline int Other::Start() { return 1; }
            inline int Start(double) { return 2; }
        }"""
        command = ["clang++", "-std=c++20", "-x", "c++", "-fsyntax-only",
                   "-Xclang", "-ast-dump=json", "-Xclang", "-ast-dump-filter=Foundation", "-"]
        ast = json.loads(subprocess.check_output(command, input=source))
        entries = list(foundation.collect(Path("Example.h"), source, ast))
        names = [entry.key for entry in entries if entry.kind != "类型"]
        self.assertCountEqual(names, ["Endpoint::Start", "Endpoint::Start", "Other::Start", "Start"])
        self.assertEqual(next(e.kind for e in entries if e.key == "Start"), "函数")


if __name__ == "__main__":
    unittest.main()
