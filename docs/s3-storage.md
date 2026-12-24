# Saving the club data in Amazon S3

By default the server saves each sport's club data in `server/data/<sport>.json`. With `DATA_STORE=s3`
it saves it in an S3 bucket instead, and nothing is saved on the server itself: a new server loads
everything from S3.

How it behaves:

- When the server starts, it loads each sport's file from S3 and keeps a working copy in memory.
- Every change (a sign-up, a message, a staff edit) is saved to S3 before the person sees it
  confirmed. If the save fails, the change is dropped and they're asked to try again.
- A save only replaces the version the server loaded. If the file was changed somewhere else in the
  meantime, S3 refuses the save, the server loads the newer file, and the person is asked to try again.
- If the server can't reach the bucket, or a file in it can't be read, the server doesn't start and
  its log says why. It never replaces data it couldn't read.
- Run one server per bucket folder (`S3_PREFIX`).

## 1. Create the bucket (once)

1. In the S3 console, create a bucket in the same region as the server. Leave **Block all public
   access** on.
2. Bucket → **Properties** → **Bucket Versioning** → **Enable**. Every save then keeps the version
   before it, so any change can be undone.
3. Optional: Bucket → **Management** → **Create lifecycle rule** → **Permanently delete noncurrent
   versions of objects** after 90 days, so old versions don't pile up forever.

## 2. Give the server permission

This policy lets the server read and save the club data files, but not delete them or their old
versions. Replace `your-bucket-name`, and `club-data/` if you change `S3_PREFIX`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadAndSaveClubData",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::your-bucket-name/club-data/*"
    },
    {
      "Sid": "TellNoDataYetFromNoPermission",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::your-bucket-name"
    }
  ]
}
```

- **On EC2:** create an IAM role with this policy and attach it to the instance. No keys are stored
  on the server.
- **Anywhere else** (for example Lightsail): create an IAM user with only this policy, create an
  access key for it, and put it in `.env` as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Never
  commit `.env`.

## 3. Settings in `.env`

```
DATA_STORE=s3
S3_BUCKET=your-bucket-name
AWS_REGION=us-west-2
# S3_PREFIX=club-data/
```

Start the server. Its startup message ends with
`Club data saved in: s3://your-bucket-name/club-data/`. If something is wrong it stops and prints
`The site didn't start:` and the reason.

## Starting from data you already have

If the bucket is empty, the server starts each sport from the sample data. To keep existing data,
upload it before the first start:

```
aws s3 cp server/data/badminton.json s3://your-bucket-name/club-data/badminton.json
aws s3 cp server/data/pickleball.json s3://your-bucket-name/club-data/pickleball.json
```

## Editing or restoring a file by hand

Download the file (or an earlier version, under **Show versions**), edit it if needed, upload it, and
then restart the server. Until the restart, the site keeps showing the copy it loaded, and its next
save is refused once while it loads your file.

## Tests

`make test` runs the automated tests, including the S3 ones. Those use a stand-in for S3 on your own
computer, so they need no AWS account.
