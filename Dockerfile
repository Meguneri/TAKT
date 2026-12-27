FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN addgroup --system --gid 10001 takt \
    && adduser --system --uid 10001 --ingroup takt --home /app takt

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py ./
COPY takt_maintenance.py ./
COPY takt_release.py takt_downloads.py takt_conversation_reads.py takt_attachment_routes.py takt_state_routes.py ./
COPY takt_chat_access.py takt_chat_summaries.py takt_group_routes.py takt_search_routes.py ./
COPY takt_message_content.py takt_message_rows.py takt_message_publish.py takt_message_actions.py ./
COPY takt_search.py ./
COPY takt_media.py takt_calls.py ./
COPY takt_realtime.py takt_realtime_routes.py ./
COPY takt_push_delivery.py ./
COPY takt_push_queue.py ./
COPY takt_account.py takt_identity.py takt_breach.py takt_password_sources.py takt_admin.py ./
COPY password-screen ./password-screen
COPY takt_feeds.py ./
COPY takt_hero_packs.py ./
COPY takt_spotify.py takt_dispute.py takt_aestryon.py ./
COPY scripts/takt-data.py ./scripts/takt-data.py
COPY scripts/export-operational-metrics.py ./scripts/export-operational-metrics.py
COPY scripts/repair-image-attachments.py ./scripts/repair-image-attachments.py
COPY static ./static
COPY templates ./templates

RUN mkdir -p /data/uploads /data/downloads \
    && chown -R takt:takt /data

USER takt

EXPOSE 8000

CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "1", "--worker-class", "gevent", "--worker-connections", "256", "--timeout", "120", "--access-logfile", "-", "--access-logformat", "%(h)s %(t)s %(m)s %(U)s %(s)s %(b)s", "--error-logfile", "-", "app:app"]
