FROM alpine:3.19
RUN apk add --no-cache ca-certificates curl
COPY minio /usr/local/bin/minio
RUN addgroup -S minio && adduser -S -G minio minio  && mkdir -p /data && chown -R minio:minio /data
USER minio
EXPOSE 9000 9001
ENTRYPOINT ["minio"]
CMD ["server", "/data", "--console-address", ":9001"]
