/* Background Sync for the MySchool outbox. Text messages are a few KB. No SMS is used. */
(function () {
  function dbName() {
    return self.location.pathname.indexOf('/myschool-demo/') === 0 ? 'myschool-demo' : 'myschool'
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(dbName())
      request.onupgradeneeded = function () {
        var db = request.result
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' })
        if (!db.objectStoreNames.contains('outbox')) {
          var store = db.createObjectStore('outbox', { keyPath: 'id' })
          store.createIndex('status', 'status', { unique: false })
          store.createIndex('createdAt', 'createdAt', { unique: false })
          store.createIndex('recordId', 'recordId', { unique: false })
        }
      }
      request.onsuccess = function () { resolve(request.result) }
      request.onerror = function () { reject(request.error) }
    })
  }

  function readAll(db, storeName) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readonly')
      var request = tx.objectStore(storeName).getAll()
      request.onsuccess = function () { resolve(request.result || []) }
      request.onerror = function () { reject(request.error) }
    })
  }

  function readKey(db, key) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('kv', 'readonly')
      var request = tx.objectStore('kv').get(key)
      request.onsuccess = function () { resolve(request.result ? request.result.value : null) }
      request.onerror = function () { reject(request.error) }
    })
  }

  function putOutbox(db, row) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').put(row)
      tx.oncomplete = function () { resolve() }
      tx.onerror = function () { reject(tx.error) }
    })
  }

  function headers(auth) {
    return {
      apikey: auth.anonKey,
      Authorization: 'Bearer ' + auth.accessToken,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    }
  }

  async function sendItem(auth, item) {
    var base = String(auth.url || '').replace(/\/$/, '')
    if (item.kind === 'announcement') {
      var notice = await fetch(base + '/rest/v1/rpc/send_parent_notice', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify(item.payload || {}),
      })
      if (!notice.ok) throw new Error('Announcement is still waiting')
      return
    }
    if (item.kind === 'square') {
      var post = await fetch(base + '/rest/v1/square_posts', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({
          id: item.recordId,
          kind: item.payload.kind,
          title: item.payload.title || '',
          body: item.payload.body || '',
        }),
      })
      if (!post.ok && post.status !== 409) throw new Error('Post is still waiting')
      return
    }
    if (item.kind === 'square-reply') {
      var reply = await fetch(base + '/rest/v1/square_replies', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({ id: item.recordId, post_id: item.payload.postId, body: item.payload.body }),
      })
      if (!reply.ok && reply.status !== 409) throw new Error('Reply is still waiting')
      return
    }
    if (item.kind === 'staff' && !(item.payload && item.payload.media)) {
      var staff = await fetch(base + '/rest/v1/staff_posts', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({
          id: item.recordId,
          school_id: item.schoolId,
          author_id: item.payload.authorId,
          body: item.payload.body || '',
          pinned: false,
        }),
      })
      if (!staff.ok && staff.status !== 409) throw new Error('Staff message is still waiting')
      return
    }
    if (item.kind === 'channel' && !(item.payload && item.payload.mediaDataUrl)) {
      var channelPost = await fetch(base + '/rest/v1/channel_posts', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({
          id: item.recordId,
          channel_id: item.payload.channelId,
          school_id: item.schoolId,
          author_id: item.payload.authorId,
          author_name: item.payload.authorName || '',
          kind: item.payload.kind || 'post',
          title: item.payload.title || '',
          body: item.payload.body || '',
        }),
      })
      if (!channelPost.ok && channelPost.status !== 409) throw new Error('Channel post is still waiting')
      return
    }
    if (item.kind === 'game-score') {
      var game = await fetch(base + '/rest/v1/rpc/submit_game_score', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({
          p_score: item.payload.score || 0,
          p_islands: item.payload.islands || 0,
          p_subject: item.payload.subject || 'Mixed',
        }),
      })
      if (!game.ok) throw new Error('Score is still waiting')
      return
    }
    if (item.kind === 'inbox') {
      var inbox = await fetch(base + '/rest/v1/inbox_messages', {
        method: 'POST',
        headers: headers(auth),
        body: JSON.stringify({
          id: item.recordId,
          school_id: item.schoolId,
          recipient_user_id: item.payload.recipientId,
          sender_user_id: item.payload.senderId,
          student_id: item.payload.studentId,
          kind: 'message',
          title: item.payload.title || 'Message',
          body: item.payload.body || '',
        }),
      })
      if (!inbox.ok && inbox.status !== 409) throw new Error('Reply is still waiting')
    }
  }

  async function flushFromWorker() {
    var clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (clients.length) {
      clients.forEach(function (client) { client.postMessage({ type: 'myschool-flush-outbox' }) })
      return
    }
    var db = await openDb()
    var auth = await readKey(db, 'sync-auth')
    if (!auth || !auth.accessToken) return
    var rows = await readAll(db, 'outbox')
    for (var i = 0; i < rows.length; i += 1) {
      var item = rows[i]
      if (item.status !== 'waiting') continue
      if (item.payload && item.payload.media) continue
      await sendItem(auth, item)
      item.status = 'sent'
      await putOutbox(db, item)
    }
  }

  self.addEventListener('sync', function (event) {
    if (event.tag === 'myschool-outbox') event.waitUntil(flushFromWorker())
  })

  self.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'myschool-flush-outbox') event.waitUntil(flushFromWorker())
  })
})()
