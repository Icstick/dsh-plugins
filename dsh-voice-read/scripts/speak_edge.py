# speak_edge.py —— edge-tts 合成 + 本地播放（读 stdin 的文本，阻塞到播完）
# 为什么用 Python：edge_tts 是 Python 包，ffmpeg 转 wav 再 winsound 播，一条链零额外依赖。
# 取消 = 杀掉本进程（父进程负责），所以这里不用做中断处理。
import os
import subprocess
import sys
import tempfile
import winsound

# 必须按 UTF-8 读字节再解码：管道下 sys.stdin.read() 用的是 locale 编码（本机 cp936），
# 中文会被解成 surrogate，edge_tts 里 text.encode('utf-8') 直接抛 UnicodeEncodeError。
text = sys.stdin.buffer.read().decode("utf-8", "replace").strip()
if not text:
    sys.exit(0)

voice = os.environ.get("VOICE", "zh-CN-XiaoxiaoNeural")
rate = os.environ.get("RATE", "+0%")
pitch = os.environ.get("PITCH", "+0Hz")

with tempfile.TemporaryDirectory() as d:
    mp3 = os.path.join(d, "a.mp3")
    wav = os.path.join(d, "a.wav")
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    r = subprocess.run(
        [sys.executable, "-m", "edge_tts", "-t", text, "-v", voice, "--rate", rate, "--pitch", pitch, "--write-media", mp3],
        capture_output=True, text=True, encoding="utf-8", errors="replace", env=env,
    )
    if r.returncode != 0:
        sys.stderr.write((r.stderr or "")[-500:])
        sys.exit(2)
    r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", mp3, wav], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        sys.stderr.write((r.stderr or "")[-500:])
        sys.exit(3)
    winsound.PlaySound(wav, winsound.SND_FILENAME)
