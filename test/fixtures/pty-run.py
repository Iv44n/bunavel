# Types into an interactive program on a pseudo-terminal, for the shell completion tests.
# stdin: {"argv": [...], "cwd": "...", "env": {...}, "steps": [["text", seconds], ...]}
# stdout: everything the program wrote, as JSON (one string per step, after a startup drain).
import json, os, pty, select, sys, time

spec = json.load(sys.stdin)
pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec["cwd"])
    os.execvpe(spec["argv"][0], spec["argv"], spec["env"])


def drain(seconds):
    out = b""
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if not ready:
            continue
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        out += data
    return out.decode("utf8", "replace")


drain(1.0)
outputs = []
for text, seconds in spec["steps"]:
    os.write(fd, text.encode())
    outputs.append(drain(seconds))
try:
    os.kill(pid, 9)
except OSError:
    pass
print(json.dumps(outputs))
