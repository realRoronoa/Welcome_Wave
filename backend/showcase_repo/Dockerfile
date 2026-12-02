FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY engine ./engine
COPY webhooks ./webhooks
COPY policies ./policies
COPY examples ./examples

ENV PORT=8443
ENV POLICY_PATH=/app/policies/production.yaml
EXPOSE 8443

CMD ["python", "-m", "webhooks.server"]
