"""One tool-free Hermes turn. Only the sandbox launcher runs this module."""
import json
import os
from pathlib import Path
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer


def main():
    if (Path("/commit").read_text().strip() != "a6a705983d77be85fa50121eb5f7768f4f6c321d"
            or Path(__file__) != Path("/agent.py") or Path.cwd() != Path("/home/worker")
            or [name for _, name in socket.if_nameindex()] != ["lo"]):
        raise RuntimeError("Worker isolation unavailable")
    channel = sys.stdout
    sys.stdout = sys.stderr
    request = json.loads(sys.stdin.readline())
    model = request["model"]
    context = request["contextWindow"]
    used = False

    class Bridge(BaseHTTPRequestHandler):
        def reply(self, data):
            body = json.dumps(data).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self.reply({"data": [{"id": model, "max_model_len": context}]})

        def do_POST(self):
            nonlocal used
            if used or self.path != "/v1/chat/completions":
                return self.send_error(400)
            used = True
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            print(json.dumps(payload), file=channel, flush=True)
            response = json.loads(sys.stdin.readline())
            if not payload.get("stream"):
                return self.reply(response)
            # The external request is nonstreaming. Hermes v1.0.8 expects SSE locally.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            chunk = {"id": response["id"], "created": response["created"], "model": model,
                     "object": "chat.completion.chunk"}
            for delta, reason in [(response["choices"][0]["message"], None), ({}, "stop")]:
                chunk["choices"] = [{"index": 0, "delta": delta, "finish_reason": reason}]
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")

    with HTTPServer(("127.0.0.1", 0), Bridge) as server:
        url = f"http://127.0.0.1:{server.server_port}/v1"
        home = Path(os.environ["HERMES_HOME"])
        home.mkdir(mode=0o700)
        config = {
            "_config_version": 60,
            "model": {"default": model, "provider": "custom", "base_url": url, "context_length": context},
            "auth": {"adopt_external_logins": False}, "security": {"allow_lazy_installs": False},
            "plugins": {"enabled": [], "auto_update_check_hours": 0, "auto_apply": False},
            "toolsets": [], "mcp_servers": {}, "tools": {"tool_search": {"enabled": "off"}},
            "skills": {"project_discovery": False},
            "memory": {"memory_enabled": False, "user_profile_enabled": False},
        }
        (home / "config.yaml").write_text(json.dumps(config))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        sys.path[:0] = ["/runtime/src", "/runtime/packages"]
        from run_agent import AIAgent
        agent = AIAgent(
            model=model, provider="custom", api_mode="chat_completions", base_url=url, api_key="local",
            quiet_mode=True, max_iterations=1, enabled_toolsets=[], skip_context_files=True,
            skip_memory=True, skip_background_review=True, run_budget_seconds=110,
        )
        if agent.tools:
            raise RuntimeError("Unexpected tools")
        result = agent.run_conversation(user_message=request["text"])
        if not used or result.get("failed") or result.get("interrupted"):
            raise RuntimeError("Turn failed")
        print(json.dumps({"answer": result["final_response"]}), file=channel, flush=True)


if __name__ == "__main__":
    main()
