FROM debian:bookworm-slim AS teacher-build
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
COPY custom_game/timing/roll.cpp custom_game/timing/view.hpp /src/
RUN g++ -std=c++17 -O3 -shared -fPIC -static-libstdc++ -static-libgcc /src/roll.cpp -o /roll.so

FROM python:3.13-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    CUDA_VISIBLE_DEVICES="" CAMBIO_BOT_SLOTS=1 CAMBIO_MAX_ROOMS=8 CAMBIO_MAX_CONNECTIONS=32
WORKDIR /app
COPY web/deploy/requirements-railway.txt /app/web/deploy/requirements-railway.txt
RUN python -m pip install --no-cache-dir -r web/deploy/requirements-railway.txt \
    && python -m pip check
COPY custom_game/*.py /app/custom_game/
COPY custom_game/timing/*.py custom_game/timing/*.npz /app/custom_game/timing/
COPY --from=teacher-build /roll.so /app/custom_game/timing/roll.so
COPY distillation/__init__.py distillation/encoding.py distillation/inference.py distillation/student-v15.npz /app/distillation/
COPY web/*.py /app/web/
COPY web/templates /app/web/templates
COPY web/static /app/web/static
COPY web/deploy/wsgi.py web/deploy/railway_gunicorn.py web/deploy/start.py web/deploy/verify_storage.py /app/web/deploy/
RUN python -c "from web.student_policy import load_model; from custom_game.timing import warm_up; load_model(); warm_up()" \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin cambio
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "web.deploy.start"]
