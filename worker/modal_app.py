"""Serverless GPU deployment (scale-to-zero) on Modal.  Deploy:  modal deploy worker/modal_app.py
The resulting https URL goes into the app's "Worker URL" field (or VITE_TRYON_WORKER_URL)."""
import modal

WEIGHTS = "/weights"
vol = modal.Volume.from_name("fashn-vton-weights", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install_from_requirements("worker/requirements.txt")
    .pip_install("git+https://github.com/fashn-AI/fashn-vton-1.5.git")
    .env({"FASHN_WEIGHTS_DIR": WEIGHTS})
    .add_local_python_source("worker")
)
app = modal.App("color-season-tryon", image=image)


@app.function(gpu="L4", volumes={WEIGHTS: vol}, timeout=600, scaledown_window=120, max_containers=2)
def download_weights():
    """One-off:  modal run worker/modal_app.py::download_weights  (see the FASHN repo README for the weight download script)."""
    import subprocess

    subprocess.run(["python", "-m", "fashn_vton.download", "--weights-dir", WEIGHTS], check=True)
    vol.commit()


@app.function(gpu="L4", volumes={WEIGHTS: vol}, timeout=300, scaledown_window=120, max_containers=2)  # scale to zero after 2 idle minutes
@modal.asgi_app()
def web():
    from worker.main import app as fastapi_app

    return fastapi_app
