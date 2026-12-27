FROM alpine:3.25
RUN apk add --no-cache squid
COPY squid.conf allowed-domains.txt /etc/squid/
USER squid
EXPOSE 3128
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --start-interval=1s CMD nc -z 127.0.0.1 3128
CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
