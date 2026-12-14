variable "datacenters" {
  type    = list(string)
  default = ["dc1"]
}

variable "repo_url" {
  type    = string
  default = "https://github.com/AirBee-Project/Riskmap.git"
}

variable "repo_ref" {
  type    = string
  default = "main"
}

variable "s3_bucket" {
  type    = string
  default = "public"
}

variable "s3_prefix" {
  type    = string
  default = "riskmap/plateau-bldg"
}

variable "s3_endpoint" {
  type    = string
  default = ""
}

variable "s3_region" {
  type    = string
  default = "us-east-1"
}

variable "aws_access_key_id" {
  type = string
}

variable "aws_secret_access_key" {
  type = string
}

variable "cache_max_mb" {
  type    = number
  default = 0
}

variable "extra_args" {
  type    = string
  default = ""
}

job "plateau-bldg" {
  datacenters = var.datacenters
  type        = "batch"

  group "main" {
    restart {
      attempts = 0
      mode     = "fail"
    }

    ephemeral_disk {
      size = 150000
    }

    task "main" {
      driver = "docker"

      config {
        image   = "rust:latest"
        command = "/bin/sh"
        args = [
          "-ec",
          <<-EOF
          apt-get update
          apt-get install -y --no-install-recommends git cmake ca-certificates
          git clone --depth 1 --branch "$REPO_REF" "$REPO_URL" /work/repo
          cd /work/repo/data
          cargo run --release -p plateau-bldg -- $EXTRA_ARGS
          EOF
        ]
      }

      env {
        REPO_URL              = var.repo_url
        REPO_REF              = var.repo_ref
        S3_BUCKET             = var.s3_bucket
        S3_PREFIX             = var.s3_prefix
        AWS_ENDPOINT_URL      = var.s3_endpoint
        AWS_REGION            = var.s3_region
        AWS_ACCESS_KEY_ID     = var.aws_access_key_id
        AWS_SECRET_ACCESS_KEY = var.aws_secret_access_key
        CACHE_MAX_MB          = tostring(var.cache_max_mb)
        EXTRA_ARGS            = var.extra_args
      }

      resources {
        cpu    = 12000
        memory = 18432
      }
    }
  }
}
