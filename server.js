const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

// ── SIGNUP
app.post('/api/signup', (req, res) => {
  const { username, password} = req.body;
  if (!username || !password)
    return res.json({ success: false, message: 'Username and password required' });
  db.query(
    'INSERT INTO users (username, password, role) VALUES (?,?,?)',
    [username, password,'user'],
    (err) => {
      if (err) {
        if (err.code === 'ER_DUP_ENTRY')
          return res.json({ success: false, message: 'Username already exists' });
        return res.json({ success: false, message: err.message });
      }
      res.json({ success: true });
    }
  );
});

// ── LOGIN
app.post('/api/login', (req, res) => {
  const { username, password, role } = req.body;
  db.query(
    'SELECT * FROM users WHERE username = ? AND password = ? AND role = ?',
    [username, password, role],
    (err, rows) => {
      if (err) return res.json({ success: false, message: err.message });
      if (rows.length === 0)
        return res.json({ success: false, message: 'Invalid credentials' });
      res.json({ success: true, role: rows[0].role, username: rows[0].username });
    }
  );
});

// ── BLOOD BANKS
app.get('/api/banks', (req, res) => {
  db.query('SELECT * FROM blood_bank', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});
app.post('/api/banks', (req, res) => {
  const { bid, name, city, contact, ophr_start, ophr_end, licence_id } = req.body;
  db.query(
    'INSERT INTO blood_bank VALUES (?,?,?,?,?,?,?)',
    [bid, name, city, contact, ophr_start, ophr_end, licence_id],
    (err) => err ? res.status(500).json({ error: err.message }) : res.json({ success: true })
  );
});

// ── INVENTORY
app.get('/api/inventory', (req, res) => {
  db.query('SELECT * FROM blood_inventory', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});
app.post('/api/inventory', (req, res) => {
  const { nID, expiry_date, blood_group, units_available, bid } = req.body;
  db.query(
    'INSERT INTO blood_inventory VALUES (?,?,?,?,?)',
    [nID, expiry_date, blood_group, units_available, bid],
    (err) => err ? res.status(500).json({ error: err.message }) : res.json({ success: true })
  );
});

// ── DELETE INVENTORY
app.delete('/api/inventory/:nID', (req, res) => {
  const { nID } = req.params;
  db.query(
    'DELETE FROM blood_inventory WHERE nID = ?',
    [nID],
    (err) => err ? res.status(500).json({ error: err.message }) : res.json({ success: true })
  );
});

// ── DONORS
app.get('/api/donors', (req, res) => {
  db.query('SELECT * FROM donor', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});
app.post('/api/donors', (req, res) => {
  const { name, age, mobile_number, gender, address, blood_group, last_donated, username } = req.body;
  db.query(
    'INSERT INTO donor (name,age,mobile_number,gender,address,blood_group,last_donated,username) VALUES (?,?,?,?,?,?,?,?)',
    [name, age, mobile_number, gender, address, blood_group, last_donated, username],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      // Run allocation after new donor added
      runAllocation();
      res.json({ success: true });
    }
  );
});

// ── RECEIVERS
app.get('/api/receivers', (req, res) => {
  db.query('SELECT * FROM receiver', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});
app.post('/api/receivers', (req, res) => {
  const { name, age, mobile_number, gender, address, blood_group, urgency, username } = req.body;
  db.query(
    'INSERT INTO receiver (name,age,mobile_number,gender,address,blood_group,urgency,username) VALUES (?,?,?,?,?,?,?,?)',
    [name, age, mobile_number, gender, address, blood_group, urgency, username],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      // Run allocation after new receiver added
      runAllocation();
      res.json({ success: true });
    }
  );
});

// ── NOTIFICATIONS
app.get('/api/notifications', (req, res) => {
  const { username } = req.query;
  db.query(
    'SELECT * FROM notifications WHERE username = ? ORDER BY created_at DESC',
    [username],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    }
  );
});

app.post('/api/notifications/markread', (req, res) => {
  const { username } = req.body;
  db.query(
    'UPDATE notifications SET is_read = TRUE WHERE username = ?',
    [username],
    (err) => err ? res.status(500).json({ error: err.message }) : res.json({ success: true })
  );
});

// ── AUTO ALLOCATION ENGINE
const compatibility = {
  'A+':  ['A+','A-','O+','O-'],
  'A-':  ['A-','O-'],
  'B+':  ['B+','B-','O+','O-'],
  'B-':  ['B-','O-'],
  'O+':  ['O+','O-'],
  'O-':  ['O-'],
  'AB+': ['A+','A-','B+','B-','O+','O-','AB+','AB-'],
  'AB-': ['A-','B-','O-','AB-'],
};

function runAllocation() {
  // Get all receivers, donors, banks
  db.query('SELECT * FROM receiver', (err, receivers) => {
    if (err || !receivers.length) return;
    db.query('SELECT * FROM donor', (err, donors) => {
      if (err || !donors.length) return;
      db.query('SELECT * FROM blood_bank', (err, banks) => {
        if (err || !banks.length) return;

        const urgencyOrder = ['High', 'Medium', 'Low'];
        const sorted = [...receivers].sort((a, b) =>
          urgencyOrder.indexOf(a.urgency) - urgencyOrder.indexOf(b.urgency)
        );

        sorted.forEach(receiver => {
          // Find compatible donor
          const match = donors.find(d =>
            compatibility[receiver.blood_group]?.includes(d.blood_group)
          );
          if (!match) return;

          // Find a blood bank that has the required blood group
          db.query(
            `SELECT bb.*, bi.blood_group, bi.units_available 
             FROM blood_bank bb 
             JOIN blood_inventory bi ON bb.bid = bi.bid 
             WHERE bi.blood_group = ? AND bi.units_available > 0 
             LIMIT 1`,
            [receiver.blood_group],
            (err, bankRows) => {
              if (err || !bankRows.length) return;
              const assignedBank = bankRows[0];

              // Check if notification already sent for this pair
              db.query(
                'SELECT * FROM notifications WHERE username = ? AND message LIKE ?',
                [receiver.username, `%${match.name}%`],
                (err, existing) => {
                  if (err || existing.length > 0) return; // already notified

                  // Notify RECEIVER
                  if (receiver.username) {
                    db.query(
                      'INSERT INTO notifications (username, message) VALUES (?,?)',
                      [
                        receiver.username,
                        `✅ Match Found! Donor "${match.name}" (${match.blood_group}) has been matched to you. ` +
                        `Your blood will be arranged from Blood Bank: "${assignedBank.name}", ` +
                        `located in ${assignedBank.city}. Contact: ${assignedBank.contact}. ` +
                        `Bank ID: ${assignedBank.bid}.`
                      ],
                      (err) => { if (err) console.error('Notify receiver error:', err.message); }
                    );
                  }

                  // Notify DONOR
                  if (match.username) {
                    db.query(
                      'INSERT INTO notifications (username, message) VALUES (?,?)',
                      [
                        match.username,
                        `🩸 Your donation is being put to use! Your blood (${match.blood_group}) ` +
                        `has been matched to receiver "${receiver.name}" who needs it urgently (${receiver.urgency} urgency). ` +
                        `It will be dispatched from Blood Bank: "${assignedBank.name}" (ID: ${assignedBank.bid}), ` +
                        `${assignedBank.city}. Thank you for saving a life! ❤️`
                      ],
                      (err) => { if (err) console.error('Notify donor error:', err.message); }
                    );
                  }
                }
              );
            }
          );
        });
      });
    });
  });
}

app.listen(3000, () => console.log('Server running → http://localhost:3000'));