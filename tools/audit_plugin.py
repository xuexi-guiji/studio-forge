#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DSH plugin package auditor.

Turns the "must" rules of the development doc package into machine checks, so
doc-vs-code drift shows up as a number instead of an opinion.

Usage:
  python3 audit_plugin.py sample --count 20 --seed 1 --exclude ledger.json
  python3 audit_plugin.py audit  <pkg_dir> [<pkg_dir> ...]
  python3 audit_plugin.py sample --count 20 --seed 2 --exclude ledger.json --audit

Repo root defaults to the checkout beside this package; override with DSH_REPO.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import glob

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None


class JsTagLoader(yaml.SafeLoader if yaml else object):
    """SafeLoader that tolerates this repo's custom `!!js` config tag.

    patch files evaluate `!!js` at load time; for structure checks we only need
    the mapping shape, so the tagged scalar becomes an inert placeholder string.
    """

    if yaml:
        yaml.SafeLoader.add_constructor(
            "tag:yaml.org,2002:js",
            lambda loader, node: "<js>",
        )

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_REPO = os.environ.get(
    "DSH_REPO",
    os.path.abspath(os.path.join(HERE, "..", "..", ".tmp_dsh")),
)

CORDIS = "@deepseek-ai/cordis"


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def read(path, limit=200000):
    try:
        with open(path, encoding="utf-8", errors="ignore") as f:
            return f.read(limit)
    except Exception:
        return ""


def root_version(repo):
    pkg = load_json(os.path.join(repo, "package.json")) or {}
    return pkg.get("version")


_KEY_CACHE = {}


def known_slot_keys(repo):
    """Slot keys the shipped surface actually declares.

    Two sources, both authoritative: the generated client catalog (the exhaustive
    contract `cordis_inspect what:"client"` serves) and SlotMap declaration blocks
    across client packages.
    """
    if repo in _KEY_CACHE:
        return _KEY_CACHE[repo]
    keys = set()
    cat = read(
        os.path.join(repo, "packages/extensions/cordis-client-runner/src/client/slot-catalog.ts"),
        8_000_000,
    )
    keys |= set(re.findall(r"^\s+key: '([^']+)'", cat, re.M))
    for f in glob.glob(os.path.join(repo, "packages", "*", "*", "src", "**", "*.*"), recursive=True):
        if not f.endswith((".ts", ".tsx")):
            continue
        if os.path.basename(f) in ("api-catalog.ts", "slot-catalog.ts"):
            continue  # generated documentation catalogs, not declarations
        t = read(f, 400000)
        if "SlotMap" not in t and "SlotFactoryMap" not in t:
            continue
        # Two declaration surfaces: ordinary Slots and reusable Component Factories.
        for block in re.findall(r"interface\s+(?:SlotMap|SlotFactoryMap)\s*\{(.*?)\n\s*\}", t, re.S):
            keys |= set(re.findall(r"'([a-z][A-Za-z0-9.\-]+)'\s*:", block))
            keys |= set(re.findall(r'"([a-z][A-Za-z0-9.\-]+)"\s*:', block))
    # Child Slots are also declared where they are registered, inside a children map.
    for f in glob.glob(os.path.join(repo, "packages", "*", "*", "src", "client", "**", "*.*"), recursive=True):
        if not f.endswith((".ts", ".tsx")):
            continue
        t = read(f, 400000)
        keys |= set(re.findall(r"registerFactory\(\s*\{\s*name:\s*'([a-z][A-Za-z0-9.\-]+)'", t))
        keys |= set(re.findall(r"registerFactory\(\s*\{\s*name:\s*\"([a-z][A-Za-z0-9.\-]+)\"", t))
        for m in re.finditer(r"children:\s*\{", t):
            i, depth = m.end(), 1
            while i < len(t) and depth:
                ch = t[i]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                i += 1
            keys |= set(re.findall(r"'([a-z][A-Za-z0-9.\-]+)'\s*:", t[m.end():i]))
    _KEY_CACHE[repo] = keys
    return keys


def all_packages(repo):
    out = []
    for pj in glob.glob(os.path.join(repo, "packages", "*", "*", "package.json")):
        d = os.path.dirname(pj)
        if os.path.isdir(os.path.join(d, "src")) or os.path.isdir(os.path.join(d, "lib")):
            out.append(d)
    return sorted(out)


_ROW_CACHE = {}


def mounted_names(repo):
    """Package names that some bundle actually mounts as a composition row.

    Authoritative signal for "this package is a plugin": a library is imported by
    other code, a plugin is named by a patch row. Patches also name local files by
    path, so both forms are collected.
    """
    if repo in _ROW_CACHE:
        return _ROW_CACHE[repo]
    names, paths = set(), set()
    patches = glob.glob(os.path.join(repo, "packages", "*", "*", "cordis.patch.yml"))
    patches += glob.glob(os.path.join(repo, "apps", "*", "cordis.patch.yml"))
    patches += glob.glob(os.path.join(repo, "**", "cordis.patch.yml"), recursive=True)
    for p in set(patches):
        if "/node_modules/" in p:
            continue
        t = read(p, 400000)
        names |= set(re.findall(r"^\s+name:\s*['\"]?(@?[A-Za-z0-9@/._-]+)", t, re.M))
        paths |= {os.path.normpath(os.path.join(os.path.dirname(p), m)) for m in
                  re.findall(r"^\s+name:\s*['\"]?([./][A-Za-z0-9@/._-]+\.(?:ts|js|mjs))", t, re.M)}
    _ROW_CACHE[repo] = (names, paths)
    return names, paths


def surface(pkg_dir, pkg, repo):
    """Classify how this package reaches the runtime — the gate selector."""
    name = pkg.get("name") or ""
    dsh = pkg.get("dsh") or {}
    src = "".join(read(f, 400000) for f in glob.glob(os.path.join(pkg_dir, "src", "*.ts"))[:4])
    has_entry = bool(re.search(r"export\s+(async\s+)?(function\s+)?apply|export\s+default", src))
    has_service = "extends Service" in src or bool(re.search(r"super\(\s*[A-Za-z_$][\w$]*\s*,", src))
    names, paths = mounted_names(repo)
    if "client" in dsh:
        return "client-row"           # browser half is mounted by the shell registry
    if "bundle" in dsh:
        return "bundle"               # contributes a patch layer, no row needed
    if "sessionFormatMigration" in dsh:
        return "manifest-contract"    # host imports a named export by manifest
    if name in names or os.path.normpath(pkg_dir) in paths:
        return "row"                  # mounted plugin row
    if has_entry or has_service:
        return "plugin-unmounted"     # a plugin that nothing currently mounts
    return "library"                  # pure library: no Cordis lifecycle at all


def classify(pkg_dir):
    pkg = load_json(os.path.join(pkg_dir, "package.json")) or {}
    dsh = pkg.get("dsh") or {}
    tags = []
    if "bundle" in dsh:
        tags.append("bundle")
    if "client" in dsh:
        tags.append("client")
    name = pkg.get("name") or ""
    src = read(os.path.join(pkg_dir, "src", "index.ts"), 999999)
    if "ctx.tools.register" in src or re.search(r"tool-", name):
        tags.append("tool")
    if re.search(r"extends Service", src) or re.search(r"super\(\s*[A-Za-z_$][\w$]*\s*,", src):
        tags.append("service")
    return tags or ["other"], pkg


def audit(pkg_dir, repo):
    """Return {pkg, name, tags, checks:{id:{ok,detail}}, facts:{...}}."""
    rel = os.path.relpath(pkg_dir, repo)
    pkg = load_json(os.path.join(pkg_dir, "package.json"))
    res = {"pkg": rel, "name": None, "tags": [], "checks": {}, "facts": {}}
    if not pkg:
        res["checks"]["json"] = (False, "package.json missing/unparsable")
        return res

    tags, _ = classify(pkg_dir)
    res["tags"] = tags
    res["name"] = pkg.get("name")
    dsh = pkg.get("dsh") or {}
    checks = res["checks"]
    surf = surface(pkg_dir, pkg, repo)
    res["facts"]["surface"] = surf
    # Only packages that actually enter a Cordis lifecycle are graded on lifecycle rules.
    lifecycle = surf in ("row", "plugin-unmounted", "client-row")
    PLUGIN_ONLY = {"P2_inject_names", "P3_service_key", "P4_effect_cleanup", "S1_service_key_style"}

    def chk(cid, fn):
        if cid in PLUGIN_ONLY and not lifecycle:
            checks[cid] = (None, f"not a Cordis package ({surf})")
            return
        try:
            ok, detail = fn()
        except Exception as e:  # never let one check kill the audit
            ok, detail = False, f"check crashed: {e}"
        checks[cid] = (ok, detail)

    # ── universal manifest rules ───────────────────────────────────────────
    chk("M1_type_module", lambda: (pkg.get("type") == "module", f"type={pkg.get('type')}"))

    def m2():
        exp = pkg.get("exports")
        if isinstance(exp, str):
            return True, "string export"
        return bool(isinstance(exp, dict) and "." in exp), "exports['.'] missing" if isinstance(exp, dict) else "no exports"

    chk("M2_dot_export", m2)
    chk("M3_files", lambda: (bool(pkg.get("files")), "files missing" if not pkg.get("files") else f"{len(pkg['files'])} entries"))

    def m4():
        peer = (pkg.get("peerDependencies") or {}).get(CORDIS)
        dev = (pkg.get("devDependencies") or {}).get(CORDIS)
        if not peer and not dev:
            return False, "cordis absent from both peerDeps and devDeps"
        if peer != dev:
            return False, f"peer={peer} dev={dev} (ranges differ)"
        return True, peer

    chk("M4_cordis_peer_eq_dev", m4)

    def m5():
        """In-repo packages mirror the root version; standalone plugins choose their own."""
        if not os.path.abspath(pkg_dir).startswith(os.path.abspath(repo) + os.sep):
            return None, f"out-of-repo (version={pkg.get('version')}, free to choose)"
        rv = root_version(repo)
        v = pkg.get("version")
        return (v == rv, f"version={v} root={rv}")

    chk("M5_version_matches_root", m5)

    def m6():
        main = pkg.get("main")
        types = pkg.get("types")
        ok = main == "lib/index.js" and isinstance(types, str) and types.startswith("lib/types/")
        return ok, f"main={main} types={types}"

    chk("M6_artifact_paths", m6)

    # ── plugin code surface ───────────────────────────────────────────────
    src = read(os.path.join(pkg_dir, "src", "index.ts"), 1_000_000)
    has_default = re.search(r"export\s+default", src) is not None
    has_apply = re.search(r"export\s+(async\s+)?function\s+apply|export\s+const\s+apply|\bapply\s*\(", src) is not None
    top_src = "".join(read(f, 400000) for f in sorted(glob.glob(os.path.join(pkg_dir, "src", "*.ts"))))
    has_class = re.search(r"extends\s+Service", top_src) is not None
    src = top_src or src

    def p1():
        if has_apply or has_default or has_class:
            return True, f"apply={has_apply} default={has_default} class={has_class}"
        # A pure-assembly bundle legitimately has no plugin body: its substance is the patch.
        if "bundle" in dsh and dsh["bundle"]:
            return True, "pure bundle: no plugin entry required (patch is the substance)"
        # A manifest-contract package exports a named capability the host imports by name.
        if "sessionFormatMigration" in dsh:
            return True, "manifest-contract package: exports a named capability, no apply"
        # A library package is not a plugin at all; it exports helpers for other packages.
        if not dsh:
            return True, "library package: exports helpers, never mounted as a row"
        return False, f"plugin package without apply/default/Service: apply={has_apply}"

    chk("P1_plugin_shape", p1)

    def p2():
        m = re.search(r"export\s+const\s+inject\s*(?::[^=]+)?=\s*\[([^\]]*)\]", src, re.S)
        if not m:
            return True, "no inject (optional)"
        names = re.findall(r"'([^']+)'|\"([^\"]+)\"", m.group(1))
        vals = [a or b for a, b in names]
        res["facts"]["inject"] = vals
        return all(v and " " not in v for v in vals), f"inject={vals}"

    chk("P2_inject_names", p2)

    def class_bodies(text, base):
        """Yield the body text of every class whose heritage mentions `base`."""
        for m in re.finditer(r"class\s+\w+[^\n{]*extends\s+[\w$.]*?\b" + base + r"\b", text):
            i = text.find("{", m.end())
            if i < 0:
                continue
            depth, j = 1, i + 1
            while j < len(text) and depth:
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            yield text[i + 1:j]

    def p3():
        """Only super() calls inside a Service subclass are service keys.

        Error subclasses also call super(message, 'CODE'); those are codes, not keys.
        Concrete services pass a key literal, abstract bases pass a key parameter down.
        """
        bodies = list(class_bodies(src, "Service"))
        supers, param_key = [], False
        for body in bodies:
            supers += re.findall(r"super\(\s*[A-Za-z_$][\w$]*\s*,\s*'([^']+)'", body)
            supers += re.findall(r'super\(\s*[A-Za-z_$][\w$]*\s*,\s*"([^"]+)"', body)
            if re.search(r"super\(\s*[A-Za-z_$][\w$]*\s*,\s*[A-Za-z_$][\w$]*\s*\)", body):
                param_key = True
        has_class = bool(bodies)
        res["facts"]["services"] = sorted(set(supers))
        service_classes = [c for c in re.findall(r"class\s+(\w+)[^\n{]*extends\s+Service", src)]
        if not service_classes and not supers:
            return True, "no Service subclass"
        if service_classes and not supers and not param_key:
            return False, "Service subclass without super(ctx,'name')"
        if param_key and not supers:
            return True, "abstract Service base: key supplied by subclasses"
        return True, f"services={sorted(set(supers))}"

    chk("P3_service_key", p3)

    def s1():
        """Each dot-separated segment is camelCase with a lowercase first letter.

        Dotted keys are legal and create a nested namespace: `connection.authentication`
        is read as `ctx.connection.authentication`.
        """
        bad = []
        for s in res.get("facts", {}).get("services", []):
            if not all(re.match(r"^[a-z][A-Za-z0-9]*$", seg) for seg in s.split(".")):
                bad.append(s)
        return (not bad, f"bad service keys {bad}" if bad else "ok")

    chk("S1_service_key_style", s1)

    def p4():
        """Unowned timers are the failure; self-managed ones with a stop path are fine."""
        files = [
            f for f in glob.glob(os.path.join(pkg_dir, "src", "**", "*.ts"), recursive=True)
            if "src/client" not in f and "/client/" not in f
        ]
        all_src = "".join(read(f) for f in files)
        leaks = [os.path.relpath(f, pkg_dir) for f in files if "setInterval(" in read(f)]
        if not leaks:
            return True, "no timers"
        if "ctx.effect" in all_src:
            return True, "timer under ctx.effect"
        if re.search(r"clearInterval|\.unref\(", all_src):
            return True, f"self-managed timer with stop path ({leaks[0]})"
        return False, f"timer with no release path: {leaks}"

    chk("P4_effect_cleanup", p4)

    # ── client rules ─────────────────────────────────────────────────────
    client = dsh.get("client")

    def c1():
        if not client:
            return True, "n/a"
        exp = pkg.get("exports")
        ok = isinstance(exp, dict) and "./client" in exp
        return ok, "exports['./client'] missing" if not ok else "ok"

    chk("C1_client_export", c1)

    def c2():
        if not client:
            return True, "n/a"
        plat = client.get("platform")
        return plat == "web", f"platform={plat}"

    chk("C2_client_platform", c2)

    def c3():
        """Every artifact the ./client export points at must ship in files."""
        if not client:
            return True, "n/a"
        exp = pkg.get("exports") or {}
        target = exp.get("./client")
        targets = []
        if isinstance(target, str):
            targets = [target]
        elif isinstance(target, dict):
            targets = [v for k, v in target.items() if k in ("default", "browser", "node", "import", "require") and isinstance(v, str)]
        files = pkg.get("files") or []
        missing = [t for t in targets if not any(str(f).lstrip("./") in t.lstrip("./") or t.lstrip("./") in str(f) for f in files)]
        if not targets:
            return False, "no resolvable ./client target"
        return (not missing, f"not in files: {missing}" if missing else f"{targets[0]} shipped")

    chk("C3_client_files", c3)

    def c4():
        """Two shapes: a single default, or conditional browser/node faces."""
        if not client:
            return True, "n/a"
        c = (pkg.get("exports") or {}).get("./client")
        targets = []
        if isinstance(c, str):
            targets = [c]
        elif isinstance(c, dict):
            targets = [v for k, v in c.items() if k != "types" and isinstance(v, str)]
        ok = bool(targets) and all(t.startswith("./lib/") for t in targets)
        return ok, f"client targets={targets}"

    chk("C4_client_out", c4)

    def c5():
        """Three sanctioned variants: browser-only, split host/client, host-heavy."""
        if not client:
            return True, "n/a"
        root = read(os.path.join(pkg_dir, "tsconfig.json"), 40000)
        client_cfg = read(os.path.join(pkg_dir, "tsconfig.client.json"), 40000)
        if "files" in root and re.search(r'"files"\s*:\s*\[\s*\]', root):
            ok = "tsconfig.base.client.json" in client_cfg
            return ok, "split: solution root + tsconfig.client.json" if ok else "split but client face missing base.client"
        if "tsconfig.base.client.json" in root:
            return True, "browser face extends base.client"
        if "tsconfig.base.json" in root and re.search(r'"DOM"', root):
            return True, "host-heavy client package: base.json + DOM libs"
        if "tsconfig.base.json" in root and os.path.exists(os.path.join(pkg_dir, "tsdown.config.ts")):
            return True, "host-only tsc face (no DOM); browser artifact built by clientBundle"
        return False, "no sanctioned tsconfig variant"

    chk("C5_client_tsconfig", c5)

    def c6():
        """A functional plugin exports apply/inject; a browser library exports a service or helpers."""
        if not client:
            return True, "n/a"
        ci = os.path.join(pkg_dir, "src", "client", "index.ts")
        ci2 = os.path.join(pkg_dir, "src", "client", "index.tsx")
        t = read(ci) or read(ci2)
        if not t:
            return False, "src/client/index.* missing"
        plugin = re.search(
            r"export\s+(async\s+)?function\s+apply|export\s+(const|let)\s+apply|export\s+default\s+(async\s+)?function"
            r"|export\s*\{\s*(async\s+)?(apply|inject)|export\s+\*\s+from",
            t,
        ) is not None
        library = re.search(r"export\s+(class|function|const|interface|type)", t) is not None
        if plugin:
            return True, "functional plugin half"
        if library:
            return True, "browser service/library half (no apply required)"
        return False, "client half exports nothing usable"

    chk("C6_client_half", c6)

    def c7():
        """Collect keys passed to the slot API specifically (not any dotted string)."""
        if not client:
            return True, "n/a"
        keys = set()
        pats = [
            r"slots\.inject\(\s*'([a-z][A-Za-z0-9.\-]+)'",
            r"slots\.inject\(\s*\"([a-z][A-Za-z0-9.\-]+)\"",
            r"register\(\s*\{\s*name:\s*'([a-z][A-Za-z0-9.\-]+)'",
            r"name:\s*'([a-z][A-Za-z0-9\-]+(?:\.[a-z0-9\-]+)+)'",
            r"renderSlots\(\s*'([a-z][A-Za-z0-9.\-]+)'",
            r"renderFactorySlot\(\s*'([a-z][A-Za-z0-9.\-]+)'",
            r"FactoryComponentPropsOf<'([a-z][A-Za-z0-9.\-]+)'",
            r"children:\s*\{\s*'([a-z][A-Za-z0-9.\-]+)'",
        ]
        for f in glob.glob(os.path.join(pkg_dir, "src", "client", "**", "*.*"), recursive=True):
            if os.path.basename(f) in ("api-catalog.ts", "slot-catalog.ts"):
                continue
            t = read(f)
            for p in pats[:-1]:
                keys |= set(re.findall(p, t))
            # `name:` only counts when the same block also talks to the slot API.
            if "slots." in t:
                keys |= set(re.findall(pats[-1], t))
        res["facts"]["slot_keys"] = sorted(
            k for k in keys if not k.startswith(("dsh.", "ctx."))
        )
        return True, f"{len(res['facts']['slot_keys'])} slot keys"

    chk("C7_slot_keys", c7)

    def c8():
        """Every registered key must be a real declaration, not an invented name."""
        if not client:
            return True, "n/a"
        used = res.get("facts", {}).get("slot_keys") or []
        if not used:
            return True, "no keys found"
        # Without the official catalog there is nothing to compare against: degrade to
        # n/a instead of calling a correct key "undeclared" (C7 still reports the keys).
        catalog = os.path.join(repo, "packages/extensions/cordis-client-runner/src/client/slot-catalog.ts") if repo else ""
        if not catalog or not os.path.exists(catalog):
            return True, "n/a (no --repo: cannot verify against the official slot map)"
        known = known_slot_keys(repo)
        unknown = [k for k in used if k not in known and "." in k]
        return (not unknown, f"undeclared slot keys {unknown}" if unknown else f"{len(used)} keys all declared")

    chk("C8_slot_key_declared", c8)

    def t1():
        """A tool must declare output{render}; presenters live outside output."""
        if "ctx.tools.register" not in src and "defineTool(" not in src:
            return True, "n/a"
        if "output:" not in src or "render:" not in src:
            # Definitions may be produced elsewhere: a shared factory, or the package may simply
            # own the registry / guarded runner rather than define a tool.
            if re.search(r"ctx\.tools\.register\(\s*[A-Za-z_$][\w$]*\(", src):
                return True, "definition delegated to a factory (fields live in the factory)"
            return True, "no inline definition visible (registry or delegation) — nothing to grade"
        m = re.search(r"output:\s*\{", src)
        if m:
            i, depth, buf = m.end(), 1, []
            while i < len(src) and depth:
                ch, i = src[i], i + 1
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                buf.append(ch)
            inner = "".join(buf)
            if "presentCall" in inner or "presentResult" in inner:
                return False, "presentCall/presentResult nested inside output (must be top-level)"
        return True, "output shape ok"

    chk("T1_tool_output_shape", t1)

    def t2():
        """output.schema is a strict JSON Schema subset: required lives on the object, not per property.

        The runtime rejects `properties.ok.required`, and the plugin then logs `did not activate`
        while boot itself succeeds — the failure is invisible unless you read stderr. Proven E2E.
        """
        text = src
        if "ctx.tools.register" not in text and "defineTool(" not in text:
            # Hand-written JS plugins (no src/, no build) still need the same dialect check.
            for candidate in ("src/index.tsx", "src/index.js", "lib/index.js", "index.js"):
                text = read(os.path.join(pkg_dir, candidate), 400000)
                if "ctx.tools.register" in text or "defineTool(" in text:
                    break
        if "ctx.tools.register" not in text and "defineTool(" not in text:
            return True, "n/a"
        m = re.search(r"schema:\s*\{", text)
        if not m:
            return True, "no inline output schema visible"
        i, depth, buf = m.end(), 1, []
        while i < len(text) and depth:
            ch, i = text[i], i + 1
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            buf.append(ch)
        inner = "".join(buf)
        per_property = re.search(r"\{[^{}]*required:\s*true[^{}]*\}", inner)
        if per_property:
            return False, "output.schema uses per-property `required: true` (move it to `required: ['a','b']` on the object)"
        forbidden = re.search(r"\b(?:\$ref|allOf|anyOf|not|pattern|format|minLength|maxLength|minimum|maximum)\s*:", inner)
        if forbidden:
            return False, f"output.schema uses a keyword outside the supported subset ({forbidden.group(0)})"
        if re.search(r"type:\s*\[", inner):
            return False, "output.schema uses a type array (use oneOf instead)"
        return True, "output.schema uses the supported subset"

    chk("T2_output_schema_dialect", t2)

    # ── bundle rules ─────────────────────────────────────────────────────
    bundle = dsh.get("bundle")

    def b1():
        if not bundle:
            return True, "n/a"
        patch = bundle.get("patch")
        paths = patch if isinstance(patch, list) else [patch]
        missing = [p for p in paths if p and not os.path.exists(os.path.normpath(os.path.join(pkg_dir, p)))]
        return (not missing, f"missing patch files {missing}" if missing else f"{len(paths)} patch file(s)")

    chk("B1_patch_exists", b1)

    def b2():
        if not bundle or yaml is None:
            return True, "n/a"
        patch = bundle.get("patch")
        paths = patch if isinstance(patch, list) else [patch]
        problems = []
        rows = []
        for p in paths:
            fp = os.path.normpath(os.path.join(pkg_dir, p))
            if not os.path.exists(fp):
                continue
            try:
                data = yaml.load(open(fp, encoding="utf-8"), Loader=JsTagLoader)
            except Exception as e:
                problems.append(f"{p}: yaml error {e}")
                continue
            if not isinstance(data, list):
                problems.append(f"{p}: root is not a list")
                continue
            for item in data:
                if not isinstance(item, dict):
                    problems.append(f"{p}: item not a mapping")
                    continue
                for r in item.get("insert") or item.get("replace") or []:
                    if not isinstance(r, dict):
                        continue
                    rows.append(r)
                    if "id" not in r:
                        problems.append(f"{p}: row without id ({r.get('name')})")
        res["facts"]["bundle_rows"] = len(rows)
        return (not problems, "; ".join(problems) if problems else f"{len(rows)} rows, all with id")

    chk("B2_patch_shape", b2)

    def b3():
        """Informational: engines.dsh is required for distributed bundles, not in-box ones."""
        if not bundle:
            return None, "n/a"
        eng = (pkg.get("engines") or {}).get("dsh")
        res["facts"]["engines_dsh"] = eng or "absent"
        return None, f"engines.dsh={eng or 'absent'} (fine for in-box; required when distributing)"

    chk("B3_engines_dsh", b3)

    # ── docs / metadata (in-repo packages) ───────────────────────────────
    def d1():
        """Plugin READMEs carry the two model-facing sections; library READMEs do not."""
        t = read(os.path.join(pkg_dir, "README.md"), 400000)
        if not t:
            return False, "README.md missing"
        if not dsh and not has_apply and not has_default and not has_class:
            return True, "library README skeleton (Summary / Use this package)"
        ok = "Model Experience" in t and "Known Limitations" in t
        return ok, "missing Model Experience/Known Limitations" if not ok else "ok"

    chk("D1_readme_contract", d1)

    def d2():
        """Meta fields are optional; a declared value must be a non-empty string."""
        loc = os.path.join(pkg_dir, "locale", "en.json")
        if not os.path.exists(loc):
            return True, "no locale (optional)"
        data = load_json(loc) or {}
        meta = data.get("meta") or {}
        empties = [k for k, v in meta.items() if v is not None and not (isinstance(v, str) and v.strip())]
        present = [k for k, v in meta.items() if isinstance(v, str) and v.strip()]
        return (not empties, f"empty values {empties}" if empties else f"fields present: {present}")

    chk("D2_locale_meta", d2)

    def d3():
        loc_dir = os.path.join(pkg_dir, "locale")
        if not os.path.isdir(loc_dir):
            return True, "no locale dir"
        en = load_json(os.path.join(loc_dir, "en.json")) or {}
        en_keys = set((en.get("meta") or {}).keys())
        gaps = []
        for f in glob.glob(os.path.join(loc_dir, "*.json")):
            other = load_json(f) or {}
            if en_keys and en_keys - set((other.get("meta") or {}).keys()):
                gaps.append(os.path.basename(f))
        return (not gaps, f"meta gaps in {gaps}" if gaps else "ok")

    chk("D3_locale_parity", d3)

    return res


def summarize(results):
    ids = []
    for r in results:
        for cid in r["checks"]:
            if cid not in ids:
                ids.append(cid)
    ids.sort()
    print(f"\n{'check':<24}{'fail':>6}{'pass':>6}{'n/a':>6}   failing packages")
    print("-" * 100)
    totals = {}
    for cid in ids:
        fails, passes, nas = [], 0, 0
        for r in results:
            ok, detail = r["checks"].get(cid, (None, ""))
            if ok is None:
                nas += 1
                continue
            if ok:
                passes += 1
            else:
                fails.append(f"{os.path.basename(r['pkg'])}({detail})")
        totals[cid] = (passes, len(fails), nas)
        print(f"{cid:<24}{len(fails):>6}{passes:>6}{nas:>6}   {'; '.join(fails[:4])}")
    total_fail = sum(f for (_, f, _) in totals.values())
    total_pass = sum(p for (p, _, _) in totals.values())
    total_na = sum(n for (_, _, n) in totals.values())
    verdict = "PASS" if total_fail == 0 else "FAIL"
    print(f"\nRESULT: {verdict}  fail={total_fail} pass={total_pass} n/a={total_na}")
    if total_fail:
        print("下一步：逐条改上面的 failing packages，再跑一次；每项含义见 08-AI常见错误清单.md")
    return totals


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("sample")
    s.add_argument("--count", type=int, default=20)
    s.add_argument("--seed", type=int, default=1)
    s.add_argument("--exclude", default="")
    s.add_argument("--audit", action="store_true")
    s.add_argument("--json-out", default="")
    s.add_argument("--repo", default=DEFAULT_REPO)

    a = sub.add_parser("audit")
    a.add_argument("dirs", nargs="+")
    a.add_argument("--json-out", default="")
    a.add_argument("--repo", default=DEFAULT_REPO)

    w = sub.add_parser("sweep")
    w.add_argument("--count", type=int, default=50)
    w.add_argument("--seed", type=int, default=1)
    w.add_argument("--exclude", default="")
    w.add_argument("--ledger-out", default="")
    w.add_argument("--json-out", default="")
    w.add_argument("--repo", default=DEFAULT_REPO)

    args = ap.parse_args()
    repo = os.path.abspath(args.repo)

    if args.cmd == "audit":
        results = [audit(os.path.abspath(d), repo) for d in args.dirs]
    elif args.cmd == "sweep":
        pkgs = all_packages(repo)
        excluded = set()
        if args.exclude and os.path.exists(args.exclude):
            excluded = set(json.load(open(args.exclude)))
        pool = [p for p in pkgs if os.path.relpath(p, repo) not in excluded]
        rnd = random.Random(args.seed)
        rnd.shuffle(pool)
        picked = pool[: args.count]        # deterministic slice; union of rounds covers everything
        results = [audit(p, repo) for p in picked]
        if args.ledger_out:
            ledger = sorted(excluded | {os.path.relpath(p, repo) for p in picked})
            json.dump(ledger, open(args.ledger_out, "w"), ensure_ascii=False, indent=1)
            print(f"\nledger -> {args.ledger_out} ({len(ledger)} covered, {len(pkgs) - len(ledger)} left)")
    else:
        pkgs = all_packages(repo)
        excluded = set()
        if args.exclude and os.path.exists(args.exclude):
            excluded = set(json.load(open(args.exclude)))
        pool = [p for p in pkgs if os.path.relpath(p, repo) not in excluded]

        tagged = {}
        for p in pool:
            tags, _ = classify(p)
            for t in tags:
                tagged.setdefault(t, []).append(p)

        rnd = random.Random(args.seed)
        # stratified quota: client-heavy because that is the most rule-dense surface
        plan = [("client", 6), ("tool", 6), ("service", 4), ("bundle", 2), ("other", 2)]
        picked = []
        for tag, n in plan:
            cand = [p for p in tagged.get(tag, []) if p not in picked]
            rnd.shuffle(cand)
            picked.extend(cand[:n])
        if len(picked) < args.count:
            rest = [p for p in pool if p not in picked]
            rnd.shuffle(rest)
            picked.extend(rest[: args.count - len(picked)])
        picked = picked[: args.count]
        results = [audit(p, repo) for p in picked]

    for r in results:
        print(f"\n■ {r['pkg']}  [{r['name']}]  tags={r['tags']}")
        for k, v in r.get("facts", {}).items():
            if v:
                print(f"   {k}: {v}")
        for cid, (ok, detail) in r["checks"].items():
            if ok is False and detail != "n/a":
                print(f"   FAIL {cid}: {detail}")

    summarize(results)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=1)
        print(f"\njson -> {args.json_out}")


if __name__ == "__main__":
    main()
