# Sourced by both image installers. Only the API receives these Docker arguments.
prepare_verifier_docker() {
  local api_image=$1 verifier_image=$2 endpoint daemon_id api_daemon_id
  local destination=/run/insight-verifier/docker.sock
  local probe=(--pull=never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges)
  if [[ -n ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]]; then
    endpoint=$DOCKER_HOST
  else
    endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  fi
  if [[ $endpoint != unix:///* || $endpoint == *,* ]]; then
    echo 'Harbor grading requires deployment through a local Docker Unix socket.' >&2
    return 1
  fi
  verifier_socket=${endpoint#unix://}
  # Docker Desktop bind sources are resolved inside its Linux VM.
  if [[ $(docker info --format '{{.OperatingSystem}}') == 'Docker Desktop' ]]; then
    verifier_socket=/var/run/docker.sock
  fi
  daemon_id=$(docker info --format '{{.ID}}')
  verifier_args=(--mount "type=bind,src=$verifier_socket,dst=$destination,readonly"
    -e "DOCKER_HOST=unix://$destination" -e DOCKER_CONTEXT= -e "EVALUATION_HARBOR_VERIFIER_IMAGE=$verifier_image")
  # Use the numeric group seen inside the container, without changing host socket permissions.
  verifier_gid=$(docker run "${probe[@]}" "${verifier_args[@]}" --entrypoint node "$api_image" -e '
    const socket = require("node:fs").statSync(process.argv[1])
    if (!socket.isSocket()) process.exit(1)
    console.log(socket.gid)' "$destination")
  [[ $verifier_gid =~ ^[0-9]+$ ]] || return 1
  verifier_args+=(--group-add "$verifier_gid")
  api_daemon_id=$(docker run "${probe[@]}" "${verifier_args[@]}" --entrypoint docker "$api_image" info --format '{{.ID}}') || {
    echo 'The API cannot access the deployment Docker. Check socket permissions.' >&2
    return 1
  }
  if [[ -z $daemon_id || $api_daemon_id != "$daemon_id" ]]; then
    echo 'The API and installer must use the same Docker daemon.' >&2
    return 1
  fi
  # Startup only configures API access. Grading readiness is checked on demand.
  [[ ${3:-} == check ]] || return 0
  # Exercise the same API-to-volume transfer as real grading, including seccomp.
  docker run "${probe[@]}" "${verifier_args[@]}" --tmpfs=/tmp:rw,noexec,nosuid,nodev,size=96m \
    --entrypoint node "$api_image" --import tsx -e '
      require("./extensions/evaluation/benchmarks/harbor/verifier-code.ts")
        .checkVerifier(process.env.EVALUATION_HARBOR_VERIFIER_IMAGE)' || {
    echo 'Harbor verifier self-test failed. Check the image architecture, resource limits and seccomp support.' >&2
    return 1
  }
}
