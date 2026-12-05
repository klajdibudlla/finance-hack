# Coder template: Tenor (OTC trade copilot) dev workspace.
# Docker-based. Clones the repo, installs deps, writes app/.env.local from workspace parameters
# (values live in Coder, never in git), starts the app as the "Tenor" coder_app with a
# healthcheck on /api/health, and runs the thesis-health monitor as a second process.
terraform {
  required_providers {
    coder  = { source = "coder/coder" }
    docker = { source = "kreuzwerker/docker" }
  }
}

provider "docker" {}
provider "coder" {}

data "coder_provisioner" "me" {}
data "coder_workspace" "me" {}
data "coder_workspace_owner" "me" {}

variable "repo_url" {
  type    = string
  default = "https://github.com/klajdibudlla/finance-hack.git"
}

data "coder_parameter" "llm_provider" {
  name         = "llm_provider"
  display_name = "Model provider"
  description  = "gemini (needs a key) or mock (keyless demo)"
  default      = "mock"
  mutable      = true
  option {
    name  = "Gemini"
    value = "gemini"
  }
  option {
    name  = "Scripted (keyless)"
    value = "mock"
  }
}

data "coder_parameter" "gemini_api_key" {
  name         = "gemini_api_key"
  display_name = "Gemini API key"
  description  = "Optional. Stored by Coder, written to app/.env.local (chmod 600), never committed."
  default      = ""
  mutable      = true
}

data "coder_parameter" "mongodb_uri" {
  name         = "mongodb_uri"
  display_name = "MongoDB Atlas URI"
  description  = "Optional. Without it the app uses its in-memory store."
  default      = ""
  mutable      = true
}

data "coder_parameter" "cognee_api_key" {
  name         = "cognee_api_key"
  display_name = "Cognee API key"
  default      = ""
  mutable      = true
}

data "coder_parameter" "cognee_base_url" {
  name         = "cognee_base_url"
  display_name = "Cognee base URL"
  default      = ""
  mutable      = true
}

data "coder_parameter" "cognee_tenant_id" {
  name         = "cognee_tenant_id"
  display_name = "Cognee tenant id"
  default      = ""
  mutable      = true
}

resource "coder_agent" "main" {
  arch = data.coder_provisioner.me.arch
  os   = "linux"
  dir  = "/home/coder/finance-hack"

  env = {
    TENOR_LLM_PROVIDER    = data.coder_parameter.llm_provider.value
    TENOR_GEMINI_API_KEY  = data.coder_parameter.gemini_api_key.value
    TENOR_MONGODB_URI     = data.coder_parameter.mongodb_uri.value
    TENOR_COGNEE_API_KEY  = data.coder_parameter.cognee_api_key.value
    TENOR_COGNEE_BASE_URL = data.coder_parameter.cognee_base_url.value
    TENOR_COGNEE_TENANT   = data.coder_parameter.cognee_tenant_id.value
  }

  startup_script = <<-EOT
    set -e
    if ! command -v node >/dev/null; then
      curl -fsSL https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-x64.tar.xz | tar -xJ -C /tmp
      export PATH=/tmp/node-v22.11.0-linux-x64/bin:$PATH
    fi
    [ -d ~/finance-hack/.git ] || git clone ${var.repo_url} ~/finance-hack
    cd ~/finance-hack && git pull --ff-only || true
    cd app && npm ci --no-audit --no-fund
    umask 077
    {
      echo "LLM_PROVIDER=$TENOR_LLM_PROVIDER"
      [ -n "$TENOR_GEMINI_API_KEY" ] && echo "GEMINI_API_KEY=$TENOR_GEMINI_API_KEY"
      echo "GEMINI_MODEL=gemini-3.5-flash-lite"
      echo "GEMINI_FALLBACK_MODEL=gemini-flash-lite-latest"
      [ -n "$TENOR_MONGODB_URI" ] && echo "MONGODB_URI=$TENOR_MONGODB_URI"
      echo "MONGODB_DB=otc_assistant"
      if [ -n "$TENOR_COGNEE_API_KEY" ]; then
        echo "MEMORY_PROVIDER=cognee"
        echo "COGNEE_API_KEY=$TENOR_COGNEE_API_KEY"
        echo "COGNEE_BASE_URL=$TENOR_COGNEE_BASE_URL"
        echo "COGNEE_TENANT_ID=$TENOR_COGNEE_TENANT"
      fi
    } > .env.local
    chmod 600 .env.local
    nohup npx next dev -p 3001 -H 0.0.0.0 > /tmp/tenor-dev.log 2>&1 &
  EOT
}

# Thesis-health monitor: a long-running worker hosted by the workspace.
resource "coder_script" "monitor" {
  agent_id     = coder_agent.main.id
  display_name = "Tenor thesis monitor"
  icon         = "/icon/memory.svg"
  run_on_start = true
  script       = <<-EOT
    cd ~/finance-hack/app
    until curl -fs http://localhost:3001/api/health >/dev/null; do sleep 3; done
    nohup npm run monitor > /tmp/tenor-monitor.log 2>&1 &
  EOT
}

resource "coder_app" "tenor" {
  agent_id     = coder_agent.main.id
  slug         = "tenor"
  display_name = "Tenor"
  url          = "http://localhost:3001"
  icon         = "/icon/widgets.svg"
  subdomain    = true
  share        = "authenticated"

  healthcheck {
    url       = "http://localhost:3001/api/health"
    interval  = 10
    threshold = 6
  }
}

resource "docker_volume" "home" {
  name = "coder-${data.coder_workspace.me.id}-home"
}

resource "docker_container" "workspace" {
  count    = data.coder_workspace.me.start_count
  image    = "codercom/enterprise-node:ubuntu"
  name     = "coder-${data.coder_workspace_owner.me.name}-${lower(data.coder_workspace.me.name)}"
  hostname = data.coder_workspace.me.name
  entrypoint = ["sh", "-c", replace(coder_agent.main.init_script, "/localhost|127\\.0\\.0\\.1/", "host.docker.internal")]
  env        = ["CODER_AGENT_TOKEN=${coder_agent.main.token}"]
  host {
    host = "host.docker.internal"
    ip   = "host-gateway"
  }
  volumes {
    container_path = "/home/coder"
    volume_name    = docker_volume.home.name
    read_only      = false
  }
}
