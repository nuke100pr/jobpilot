FROM python:3.12-slim
WORKDIR /app
COPY apps/mcp/pyproject.toml ./
COPY apps/mcp/jobpilot_mcp ./jobpilot_mcp
RUN pip install --no-cache-dir .
ENV PORT=4200
EXPOSE 4200
CMD ["python", "-m", "jobpilot_mcp.server"]
