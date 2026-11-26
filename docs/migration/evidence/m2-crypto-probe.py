"""M2A library-only interoperability probe. Uses fictional input and no app imports."""

import json
import os
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path

import bcrypt
import jwt

ROOT = Path(__file__).resolve().parents[3]
NODE = os.environ.get("M2A_NODE", "node")
KEY = "synthetic-m2a-only-abcdefghijklmnopqrstuvwxyz012345"
NODE_CODE = r"""
const b = require(process.cwd() + '/server/node_modules/bcryptjs');
const j = require(process.cwd() + '/server/node_modules/jsonwebtoken');
const x = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const verify = (token) => {
  try { j.verify(token, x.key, {algorithms: ['HS256']}); return true; }
  catch { return false; }
};
if (x.stage === 'issue') {
  const hashes = x.passwords.map(pw => b.hashSync(pw, 10));
  const token = j.sign(x.claims, x.key, {expiresIn: '1h'});
  const expired = j.sign(x.claims, x.key, {expiresIn: -10});
  console.log(JSON.stringify({hashes, token, expired,
    variants: ['2a', '2b', '2y'].map(p => b.compareSync(x.passwords[0], '$'+p+hashes[0].slice(3))),
    bcrypt: require(process.cwd() + '/server/package-lock.json').packages['node_modules/bcryptjs'].version,
    jwt: require(process.cwd() + '/server/node_modules/jsonwebtoken/package.json').version}));
} else {
  console.log(JSON.stringify({matches: x.passwords.map((pw,i) => b.compareSync(pw, x.hashes[i])),
    tokens: x.tokens.map(verify)}));
}
"""


def call_node(root, **payload):
    run = subprocess.run(
        [NODE, "-e", NODE_CODE],
        cwd=root,
        input=json.dumps(payload | {"key": KEY}),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(run.stdout)


def rejected(token):
    try:
        jwt.decode(
            token, KEY, algorithms=["HS256"], options={"require": ["iat", "exp"]}
        )
    except jwt.InvalidTokenError:
        return True
    return False


def encode(password):
    return password.encode("utf-8")[:72]


def main():
    root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT
    samples = [
        "fictional-ascii",
        "गणित-café-🧮",
        "a" * 72,
        "a" * 71 + "é" + "tail",
        "m2\x00sample",
    ]
    claims = {
        "id": "fictional-admin",
        "username": "fixture",
        "passwordVersion": 1,
        "instituteId": "fictional-institute",
        "role": "INSTITUTE_ADMIN",
        "sessionId": "fictional-session",
    }
    node = call_node(root, stage="issue", passwords=samples, claims=claims)
    assert all(
        bcrypt.checkpw(encode(p), h.encode()) for p, h in zip(samples, node["hashes"])
    )
    assert not bcrypt.checkpw(b"wrong", node["hashes"][0].encode())
    for value in (b"bad-format", b"$unsupported$"):
        try:
            bcrypt.checkpw(b"fixture", value)
        except ValueError:
            continue
        raise AssertionError("Invalid hash accepted")
    assert all(node["variants"])
    assert all(
        bcrypt.checkpw(encode(samples[0]), ("$" + p + node["hashes"][0][3:]).encode())
        for p in ("2a", "2b", "2y")
    )
    hashes = [
        bcrypt.hashpw(encode(p), bcrypt.gensalt(rounds=10)).decode() for p in samples
    ]
    verified = jwt.decode(
        node["token"], KEY, algorithms=["HS256"], options={"require": ["iat", "exp"]}
    )
    assert all(verified[k] == value for k, value in claims.items())
    assert verified["exp"] - verified["iat"] == 3600
    py_token = jwt.encode(verified, KEY, algorithm="HS256")
    wrong_key = jwt.encode(verified, KEY + "-different", algorithm="HS256")
    wrong_algorithm = jwt.encode(verified, KEY * 2, algorithm="HS512")
    missing_exp = jwt.encode(claims | {"iat": verified["iat"]}, KEY, algorithm="HS256")
    assert all(
        rejected(t)
        for t in (
            wrong_key,
            wrong_algorithm,
            node["expired"],
            missing_exp,
            "bad-format",
        )
    )
    check = call_node(
        root,
        stage="verify",
        passwords=samples,
        hashes=hashes,
        tokens=[
            py_token,
            wrong_key,
            wrong_algorithm,
            node["expired"],
            "bad-format",
            missing_exp,
        ],
    )
    assert all(check["matches"]) and check["tokens"] == [
        True,
        False,
        False,
        False,
        False,
        True,
    ]
    print(
        json.dumps(
            {
                "pythonBcrypt": version("bcrypt"),
                "pythonJwt": version("PyJWT"),
                "nodeBcrypt": node["bcrypt"],
                "nodeJwt": node["jwt"],
                "passwordsEachDirection": len(samples),
                "passwordPrefixesEachRuntime": ["2a", "2b", "2y"],
                "bidirectionalHs256": True,
                "wrongKeyAlgorithmExpiredMalformedRejectedBoth": True,
                "missingExpiryRejectedInStrictPythonAcceptedInLegacyLibraryDefault": True,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
