FROM python:3.11-slim

RUN useradd -m -u 1000 user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    HOST=0.0.0.0 \
    PORT=7860 \
    HF_HUB_DISABLE_SYMLINKS_WARNING=1

WORKDIR $HOME/app

COPY --chown=user:user requirements.txt .

USER user

# Just a standard pip install now. The CPU flag is handled inside requirements.txt
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

COPY --chown=user:user . .

EXPOSE 7860

CMD ["python", "main.py"]