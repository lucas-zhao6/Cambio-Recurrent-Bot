FROM python:3.13-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    CUDA_VISIBLE_DEVICES="" CAMBIO_BOT_SLOTS=1 CAMBIO_MAX_ROOMS=8 CAMBIO_MAX_CONNECTIONS=32
WORKDIR /app
COPY web/deploy/requirements-railway.txt /app/web/deploy/requirements-railway.txt
RUN python -m pip install --no-cache-dir -r web/deploy/requirements-railway.txt \
    && python -m pip install --no-cache-dir --no-deps torch==2.6.0+cpu --index-url https://download.pytorch.org/whl/cpu \
    && python -m pip check
COPY game.py /app/
COPY agents/*.py /app/agents/
COPY custom_game/*.py /app/custom_game/
COPY distillation/*.py /app/distillation/
COPY web/*.py /app/web/
COPY web/templates /app/web/templates
COPY web/static /app/web/static
COPY web/deploy/wsgi.py web/deploy/railway_gunicorn.py web/deploy/start.py web/deploy/verify_storage.py /app/web/deploy/
COPY benchmarks/distillation-pilot-v1/student.pt /app/benchmarks/distillation-pilot-v1/student.pt
RUN python -c "from web.student_policy import checked_checkpoint; checked_checkpoint()" \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin cambio
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "web.deploy.start"]
