"""Translate owner-scoped collaboration reports from the legacy SQLite snapshot."""
import json


def collaboration_records(db, iso_millis):
    # Create a collaboration through its earliest accepted child, preserving history order.
    rows = db.execute("""
        SELECT 'event' AS kind,e.id AS legacyId,e.user,e.collaborationId,e.eventId AS itemKey,
               e.receivedAt AS stamp,e.bodyJson,NULL AS traceSessionId,NULL AS eventClock,
               c.id AS parentId
        FROM CollaborationEvent e LEFT JOIN Collaboration c ON c.id=e.collaborationDbId
             AND c.user=e.user AND c.collaborationId=e.collaborationId AND c.sourceType='reported'
        WHERE e.sourceType='reported'
        UNION ALL
        SELECT 'binding',b.id,b.user,b.collaborationId,b.sessionId,b.createdAt,NULL,b.traceSessionId,b.eventClock,c.id
        FROM CollaborationSessionBinding b LEFT JOIN Collaboration c
             ON c.user=b.user AND c.collaborationId=b.collaborationId AND c.sourceType='reported'
        ORDER BY stamp,kind,legacyId""")
    for row in rows:
        field = 'collaborationEvent' if row['kind'] == 'event' else 'collaborationBinding'
        key = row['legacyId']
        if not row['parentId']:
            yield dict(kind='deferred', **{field: key}, reason='missing-owned-collaboration')
            continue
        try:
            if field == 'collaborationEvent':
                body = json.loads(row['bodyJson'])
                if body['eventId'] != row['itemKey'] or body['collaborationId'] != row['collaborationId']:
                    raise ValueError('event-identity-mismatch')
            else:
                body = dict(collaborationId=row['collaborationId'], sessionId=row['itemKey'], traceSessionId=row['traceSessionId'])
                if row['eventClock'] is not None:
                    body['eventClock'] = row['eventClock']
            yield dict(kind=field, owner=row['user'], legacyId=key, parentId=row['parentId'],
                       timestamp=iso_millis(row['stamp']), body=body)
        except (ValueError, TypeError, KeyError, OverflowError) as err:
            yield dict(kind='deferred', **{field: key}, reason='invalid-legacy-collaboration-' + type(err).__name__)
