ARG RUNTIME_IMAGE
FROM ${RUNTIME_IMAGE}
USER root
WORKDIR /srv/fateluma/TH
COPY TH/ ./
RUN install -d -m 700 -o astro /var/lib/pay59-meta \
    && ln -s /app/TH/node_modules ./node_modules \
    && if [ ! -d backend/tarot_web ]; then ln -s /app/TH/backend/tarot_web backend/tarot_web; fi \
    && test -d backend/tarot_web \
    && python -m pip install --disable-pip-version-check --no-cache-dir -r backend/requirements.txt \
    && python -c "from backend.app import lunamu_book, lunamu_report; import h5_admin.service" \
    && test -s backend/lunamu_web/index.html \
    && test -d '/app/western-astrology-h5 4/site/fonts' \
    && test -d '/app/western-astrology-h5 4/site/runtime'
ENV THAI_LANDING_DIR="/app/western-astrology-h5 4/site"
USER astro
