# Installation and Maintenance

This document describes how to install Agent Insight from an RPM package on openEuler and how to start and manage the service with systemd. By default, the platform uses SQLite to store data.

## Prerequisites

- An openEuler host on the x86_64 or aarch64 architecture is available, and you have `sudo` permissions.
- A repository that provides `agent-insight` and its dependencies is configured, or you have obtained an RPM package for the current OS version and CPU architecture.
- The dependency repository is available. The RPM dependencies include Node.js 20 or later, OpenCode 1.14.39 or later, and OpenSSL 3, which `dnf` checks and installs. In an offline environment, prepare RPM packages or a local repository for these dependencies in advance.
- The service port is available. The default port is `3000`. For remote access, the path from clients to the server must allow this port.
- The disk that contains `/var/lib/agent-insight` has sufficient space to store traces, evaluation data, and backups.

Prepare AcTrail and the target agent to be observed in the task runtime environment. Installing the Agent Insight RPM package does not deploy these clients or connect their data. After the service starts, configure them as described in [Logging In and Connecting the Agent](./agent_insight_connection.md).

## Installing the RPM

### Installing from a Repository

First, check the OS, architecture, and packages that the current repository provides:

```bash
cat /etc/openEuler-release
uname -m
dnf info agent-insight
```

After confirming that the available package matches the current OS, run the installation:

```bash
sudo dnf install agent-insight
rpm -q agent-insight
```

If `dnf info agent-insight` does not find the package, first confirm with the repository provider whether the package is provided, or use the local RPM installation method described below.

### Installing from a Local RPM

After obtaining an RPM that matches the OS version and CPU architecture, run the following commands in the directory that contains the package, and replace the file name with the actual package name:

```bash
sudo dnf install './agent-insight-<version-and-release>.<arch>.rpm'
rpm -q agent-insight
```

`dnf` also needs to resolve and install dependencies from configured repositories. After the installation is complete, the service can be started.

## Starting and Verifying

After the installation is complete, enable the service at boot and start it immediately:

```bash
sudo systemctl enable --now agent-insight.service
sudo systemctl status agent-insight.service --no-pager
sudo journalctl -u agent-insight.service -n 100 --no-pager
```

The first startup initializes the database, and subsequent startups check and synchronize the data structure. After confirming that the service status is `active (running)`, check HTTP access:

```bash
curl -fsS -o /dev/null http://127.0.0.1:3000/
```

In a browser, open `http://<server-address>:3000/trace`, log in, and confirm that the **Trace Analysis** page opens. Then configure models and connect data as described in [Quick Start](./agent_insight_quickstart.md).

## Service Configuration and File Locations

The RPM package creates the `agent-insight` system user and user group, and the service runs as this user. The default file locations are as follows:

| Content | Location or Viewing Method |
| --- | --- |
| Service configuration | `/etc/agent-insight/agent-insight.env` |
| Data root directory and the HOME directory of the service user | `/var/lib/agent-insight` |
| SQLite database | `/var/lib/agent-insight/data/witty_insight.db` |
| Server programs | `/usr/lib/agent-insight` |
| systemd service unit | `/usr/lib/systemd/system/agent-insight.service` |
| Service logs | `journalctl -u agent-insight.service` |

Run the following command to edit the configuration:

```bash
sudoedit /etc/agent-insight/agent-insight.env
```

Common configuration items are as follows:

| Configuration Item | Default Value | Description |
| --- | --- | --- |
| `HOSTNAME` | `0.0.0.0` | Address that the service listens on. |
| `PORT` | `3000` | HTTP service port. |
| `AGENT_INSIGHT_DATA_DIR` | `/var/lib/agent-insight` | Data root directory. By default, the database is stored in the `data` subdirectory within it. |
| `DATABASE_URL` | `file:/var/lib/agent-insight/data/witty_insight.db` | SQLite database path. |

For example, to change `PORT=3000` to `PORT=3033`, save the file and run the following commands:

```bash
sudo systemctl restart agent-insight.service
sudo systemctl status agent-insight.service --no-pager
curl -fsS -o /dev/null http://127.0.0.1:3033/
```

Then access the page through port 3033, and connected clients must also update the platform address. After modifying this configuration file, restart the service. You do not need to modify the service unit.

You are advised to keep the default data directory. Changing the data directory requires migrating data, adjusting directory permissions and the database path, and modifying the writable directory configuration of systemd. Modifying only one environment variable is not enough to complete the migration.

## Routine Management

Run the following commands as needed:

| Operation | Command |
| --- | --- |
| View status | `sudo systemctl status agent-insight.service --no-pager` |
| Start | `sudo systemctl start agent-insight.service` |
| Stop | `sudo systemctl stop agent-insight.service` |
| Restart | `sudo systemctl restart agent-insight.service` |
| View recent logs | `sudo journalctl -u agent-insight.service -n 200 --no-pager` |
| Continuously view logs | `sudo journalctl -u agent-insight.service -f` |
| Disable startup at boot | `sudo systemctl disable agent-insight.service` |

## Backup and Upgrade

### Backup

Stop the service before the backup, and save the configuration and the data root directory in full. Do not copy only the database main file of a running service and omit files such as the WAL file:

```bash
sudo systemctl stop agent-insight.service
sudo install -d -m 700 /var/backups/agent-insight
BACKUP_FILE="/var/backups/agent-insight/agent-insight-$(date +%Y%m%d-%H%M%S).tar.gz"
sudo tar -C / -czf "$BACKUP_FILE" etc/agent-insight var/lib/agent-insight
sudo chmod 600 "$BACKUP_FILE"
sudo tar -tzf "$BACKUP_FILE" > /dev/null
```

After confirming that the backup command succeeds, you can continue with the upgrade. If you only perform a backup, run `sudo systemctl start agent-insight.service` to restore the service. The backup contains the platform configuration and user data and must be stored in a controlled location.

### Upgrade

After completing the backup and confirming that the service is stopped, upgrade to the new version in the repository:

```bash
sudo dnf upgrade agent-insight
rpm -q agent-insight
```

When you use a local RPM package, run `sudo dnf install ./<actual-package-name>.rpm` with the new package. The RPM package retains modified service configurations. After the upgrade, check whether `.rpmnew` files are generated under `/etc/agent-insight`, and merge the required configurations according to the requirements of the new version.

Start the service and check the logs and the page:

```bash
sudo systemctl start agent-insight.service
sudo systemctl status agent-insight.service --no-pager
sudo journalctl -u agent-insight.service -n 200 --no-pager
```

Confirm that historical traces and evaluation data are readable, and then run a client task once to verify that new data is reported. If the database structure synchronization fails, retain the original data and the backup and handle the failure according to the logs.

### Restoring a Backup

To restore a backup, first stop the service, retain the current `/etc/agent-insight` and `/var/lib/agent-insight` directories, use an RPM version that is compatible with the backup, restore the two directories in the backup to their original locations, and retain file owners and permissions. Do not let a running service continue to write to the database to be restored, and do not mix an old database with existing WAL files.

After the restoration, detect the Node.js path again and start the service:

```bash
sudo /usr/libexec/agent-insight-node-setup
sudo systemctl start agent-insight.service
sudo systemctl status agent-insight.service --no-pager
sudo journalctl -u agent-insight.service -n 200 --no-pager
```

End the restoration only after confirming that the page, historical data, and new task reporting work properly.

## FAQs

| Symptom | Handling Method |
| --- | --- |
| `agent-insight` cannot be found in the repository. | Confirm that the repository provides the package, or obtain a local RPM that matches the OS and architecture. |
| The installation reports missing dependencies. | Check the dependency repository to ensure that it provides the packages required by the RPM, such as Node.js, OpenCode, and OpenSSL. In an offline environment, supplement the corresponding RPM packages. |
| The service fails to start. | First view `systemctl status` and `journalctl`, and handle the first error. |
| The service user is reported as unable to use Node.js. | Confirm that a compliant Node.js is installed, run `sudo /usr/libexec/agent-insight-node-setup`, and then restart the service. |
| The local machine can access the service, but other machines cannot. | Check the listening address, access port, host firewall, and network access rules. |
| The port is already in use. | Change `PORT` in the service configuration and access the service through the new port after the restart. |
| The database is reported as read-only. | Check the owner of `/var/lib/agent-insight` and its `data` subdirectory, the permissions of the `agent-insight` user, and the disk status. |
| The database structure synchronization fails. | Retain the data and the backup and handle the failure according to the logs. Do not continue the startup by clearing the database or ignoring the initialization failure. |
