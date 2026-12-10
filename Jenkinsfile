pipeline {
  agent any
  options {
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: "10"))
    timestamps()
  }
  stages {
    stage("Checkout") {
      steps {
        checkout scm
      }
    }
    stage("Verify") {
      steps {
        sh '''
          set -e
          test -f server.mjs
          test -f package.json
          test -d public
          test -d scripts
          echo "wms-test-tools source is ready"
          git log -1 --oneline
          ls -la
        '''
      }
    }
  }
}
