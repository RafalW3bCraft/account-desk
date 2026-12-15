# Exposure stage 4. Python's standard library is the whole dependency set, so the image
# needs nothing installed beyond the interpreter; everything the service needs is present
# at run time, when there is no outbound network (stage-1 §2). The dashboard is served
# from this image and loads nothing from another host.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    STATE_DIR=/data

WORKDIR /app
COPY versions.py store.py exposure.py app.py dashboard.html ./

# The database lives on the container's own filesystem, which Docker keeps across a
# restart of the container.
RUN mkdir -p /data

EXPOSE 8080
CMD ["python", "app.py"]
