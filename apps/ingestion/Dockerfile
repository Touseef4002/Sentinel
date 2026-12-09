FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN go test ./... && CGO_ENABLED=0 go build -o /sentinel .

FROM alpine:3.22
COPY --from=build /sentinel /usr/local/bin/sentinel
USER 65534:65534
ENTRYPOINT ["sentinel"]
