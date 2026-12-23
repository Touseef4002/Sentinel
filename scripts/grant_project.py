"""Grant project access to a registered local account. Requires Compose operator access."""
import argparse
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("email")
parser.add_argument("project")
parser.add_argument("--manage-incidents", action="store_true", help="Also allow incident lifecycle changes")
args = parser.parse_args()
if not args.project.strip() or len(args.project)>256:
    parser.error("provide a project name of 1–256 characters")
sql = """INSERT INTO project_members(user_id,project,manage_incidents)
SELECT id, :'project', :'manage'::boolean FROM web_users WHERE email=:'email'
ON CONFLICT (user_id,project) DO UPDATE SET manage_incidents=project_members.manage_incidents OR excluded.manage_incidents;
SELECT count(*) FROM project_members m JOIN web_users u ON u.id=m.user_id
WHERE u.email=:'email' AND m.project=:'project';
"""
reply = subprocess.check_output(["docker","compose","exec","-T","postgres","psql","-XAtq",
    "-U","sentinel","-d","sentinel","-v","ON_ERROR_STOP=1","-v","email="+args.email.strip().lower(),
    "-v","project="+args.project,"-v","manage="+str(args.manage_incidents)],input=sql,text=True)
if reply.strip()!="1":
    raise SystemExit("Account was not found. Register it before granting access.")
print("Project access granted.")
