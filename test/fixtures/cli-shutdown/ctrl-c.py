# Run by test/cli-signals.test.ts: starts `bunavel start` in its own session, with a terminal
# (a pty on stdin) or without, waits for READY, then signals the whole process group the way a
# terminal's Ctrl-C does. Prints the CLI's exit code and its output.
import os, pty, signal, subprocess, sys

bun, bin_, cwd, mode = sys.argv[1:5]
kw = {}
if mode == 'tty':
    master, slave = pty.openpty()
    kw['stdin'] = slave
else:
    kw['stdin'] = subprocess.DEVNULL
p = subprocess.Popen([bun, bin_, 'start'], cwd=cwd, stdout=subprocess.PIPE,
                     stderr=subprocess.STDOUT, start_new_session=True, **kw)
out = b''
while b'READY' not in out:
    chunk = os.read(p.stdout.fileno(), 4096)
    if not chunk:
        break
    out += chunk
os.killpg(p.pid, signal.SIGINT)
try:
    rest, _ = p.communicate(timeout=10)
    print('EXIT', p.returncode)
except subprocess.TimeoutExpired:
    os.killpg(p.pid, signal.SIGKILL)
    rest, _ = p.communicate()
    print('EXIT hung')
print((out + rest).decode())
