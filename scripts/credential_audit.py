"""Print only aggregate credential-pattern counts across reachable Git blobs.
Run in a full checkout; this is a targeted scan, not exhaustive secret detection.
No credential values, file contents or paths are printed.
"""
import re
import subprocess
import json

RULES = {
    "private_key": re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
    "private_key_payload_like": re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[ \t]*(?:\r?\n|\\n)(?:[A-Za-z0-9+/=]{16,}[ \t]*(?:\r?\n|\\n)){2,}-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
    "github_token": re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b"),
    "aws_access_key": re.compile(rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "openai_key": re.compile(rb"\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b"),
    "literal_bearer": re.compile(rb"(?i)authorization\s*[:=]\s*['\"]Bearer [A-Za-z0-9_.-]{24,}['\"]"),
}

def run():
    shallow=subprocess.check_output(["git","rev-parse","--is-shallow-repository"],text=True).strip()
    if shallow!="false": raise RuntimeError("full history required")
    objects=subprocess.check_output(["git","rev-list","--objects","--all"],text=True).splitlines()
    ids=sorted({line.split(" ",1)[0] for line in objects})
    counts={key:0 for key in RULES}
    scanned=0
    skipped=0
    for i in range(0,len(ids),500):
        chunk=ids[i:i+500]
        meta=subprocess.check_output(["git","cat-file","--batch-check=%(objectname) %(objecttype) %(objectsize)"],input=("\n".join(chunk)+"\n").encode()).decode().splitlines()
        for row in meta:
            oid,kind,size=row.split()
            if kind!="blob": continue
            if int(size)>5_000_000: skipped+=1; continue
            data=subprocess.check_output(["git","cat-file","blob",oid])
            scanned+=1
            for rule,pat in RULES.items():
                if pat.search(data): counts[rule]+=1
    return {"scanned_blobs":scanned,"large_blobs_skipped":skipped,"pattern_hit_blobs":counts,
            "scope":"reachable refs only; targeted patterns; false positives possible; no assurance of absence"}

if __name__=="__main__":
    print(json.dumps(run(),indent=2))
