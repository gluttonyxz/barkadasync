<?php
// Never let PHP warnings leak into the JSON (some hosts have display_errors on)
ini_set('display_errors', '0');
error_reporting(E_ALL);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

/* ---------- settings (change these if you like) ---------- */
const MAX_MEMBERS = 30;
const MAX_ITEMS = 300;
const MAX_EXPENSES = 300;
const MAX_PAYMENTS = 600;
const MAX_AMOUNT = 10000000;   // per expense / payment
const MAX_ROOMS = 5000;        // total rooms the server will keep
const ROOM_KEEP_DAYS = 180;    // rooms nobody opens for this long are deleted

$dataDir = __DIR__ . '/data';
if (!is_dir($dataDir)) {
    @mkdir($dataDir, 0775, true);
}
if (!is_dir($dataDir) || !is_writable($dataDir)) {
    echo json_encode(['error' => 'The data folder is not writable. Check folder permissions.']);
    exit;
}
// Block direct browsing of room files on Apache
if (!file_exists("$dataDir/.htaccess")) {
    @file_put_contents(
        "$dataDir/.htaccess",
        "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Deny from all\n</IfModule>\n"
    );
}
if (!file_exists("$dataDir/index.html")) {
    @file_put_contents("$dataDir/index.html", '');
}

/* ---------- small helpers ---------- */
// Some free hosts don't have the mbstring extension, so we provide fallbacks
if (!function_exists('mb_substr')) {
    function mb_substr($s, $start, $len = null)
    {
        $chars = preg_split('//u', (string)$s, -1, PREG_SPLIT_NO_EMPTY);
        return $chars === false ? '' : implode('', array_slice($chars, $start, $len));
    }
}
if (!function_exists('mb_strtolower')) {
    function mb_strtolower($s)
    {
        return strtolower((string)$s);
    }
}

function respond($data)
{
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function fail($msg)
{
    respond(['error' => $msg]);
}

// Clean a text value: must be a string, valid UTF-8, no control characters
function clean($s, $max = 80)
{
    if (!is_string($s) || !preg_match('//u', $s)) {
        return '';
    }
    $s = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $s);
    $s = trim(preg_replace('/\s+/u', ' ', $s));
    return mb_substr($s, 0, $max);
}

function cleanId($s)
{
    return is_string($s) ? strtolower(preg_replace('/[^a-zA-Z0-9]/', '', $s)) : '';
}

// Read a POST value safely (arrays and other junk become '')
function post($key)
{
    $v = $_POST[$key] ?? '';
    return is_string($v) ? $v : '';
}

// A valid money amount: a normal number between 0 and MAX_AMOUNT, 2 decimals
function money($v)
{
    if (!is_numeric($v)) {
        return 0;
    }
    $f = floatval($v);
    if (!is_finite($f) || $f > MAX_AMOUNT) {
        return 0;
    }
    return round($f, 2);
}

// Very small per-IP rate limit so nobody can spam or hammer the server
function rateLimit($name, $max, $windowSeconds)
{
    global $dataDir;
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $fp = @fopen("$dataDir/rl_" . md5($name . $ip) . '.json', 'c+');
    if (!$fp) {
        return; // if the limiter can't work, don't block real users
    }
    flock($fp, LOCK_EX);
    $times = json_decode(stream_get_contents($fp), true);
    $now = time();
    $times = is_array($times) ? array_values(array_filter($times, fn($t) => $t > $now - $windowSeconds)) : [];
    $blocked = count($times) >= $max;
    if (!$blocked) {
        $times[] = $now;
    }
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode($times));
    flock($fp, LOCK_UN);
    fclose($fp);
    if ($blocked) {
        http_response_code(429);
        fail('Too many requests. Please wait a moment and try again.');
    }
}

// Delete rooms nobody has opened for a long time (and old limiter files)
function cleanupOldFiles($dataDir)
{
    $now = time();
    foreach (glob("$dataDir/room_*.json") ?: [] as $f) {
        if ($now - filemtime($f) > ROOM_KEEP_DAYS * 86400) {
            @unlink($f);
        }
    }
    foreach (glob("$dataDir/rl_*.json") ?: [] as $f) {
        if ($now - filemtime($f) > 86400) {
            @unlink($f);
        }
    }
}

$method = $_SERVER['REQUEST_METHOD'];

/* ---------- GET: load room ---------- */
if ($method === 'GET') {
    $roomId = cleanId($_GET['id'] ?? '');
    $file = "$dataDir/room_$roomId.json";
    if (!preg_match('/^[a-f0-9]{6}$/', $roomId) || !file_exists($file)) {
        rateLimit('probe', 40, 60); // stops people guessing room codes
        fail('Room not found');
    }
    $fp = fopen($file, 'r');
    flock($fp, LOCK_SH);
    $raw = stream_get_contents($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    // opening a room keeps it alive (touch at most once a day)
    if (time() - filemtime($file) > 86400) {
        @touch($file);
    }
    echo $raw;
    exit;
}

if ($method !== 'POST') {
    fail('Invalid request method.');
}

$action = post('action');

/* ---------- POST: create room ---------- */
if ($action === 'create_room') {
    rateLimit('create', 15, 3600);

    $title = clean(post('title'), 60);
    if ($title === '') {
        $title = 'Barkada Outing';
    }

    $members = [];
    foreach (explode(',', post('members')) as $m) {
        $m = clean($m, 30);
        if ($m === '') {
            continue;
        }
        if (mb_strtolower($m) === 'anyone') {
            fail('"Anyone" is a reserved name. Please use a different name.');
        }
        if (!in_array(mb_strtolower($m), array_map('mb_strtolower', $members), true)) {
            $members[] = $m;
        }
    }
    $members = array_slice($members, 0, MAX_MEMBERS);

    if (empty($members)) {
        fail('Please enter at least one member.');
    }

    if (mt_rand(1, 10) === 1) {
        cleanupOldFiles($dataDir);
    }
    if (count(glob("$dataDir/room_*.json") ?: []) >= MAX_ROOMS) {
        fail('The server is full right now. Please try again later.');
    }

    do {
        $roomId = bin2hex(random_bytes(3));
    } while (file_exists("$dataDir/room_$roomId.json"));

    $room = [
        'id' => $roomId,
        'title' => $title,
        'members' => $members,
        'checklist' => [],
        'expenses' => [],
        'payments' => [],
    ];

    file_put_contents("$dataDir/room_$roomId.json", json_encode($room, JSON_UNESCAPED_UNICODE), LOCK_EX);
    respond(['room_id' => $roomId]);
}

/* ---------- POST: mutate room (locked read-modify-write) ---------- */
rateLimit('write', 240, 60);

$roomId = cleanId(post('id'));
$file = "$dataDir/room_$roomId.json";
if (!preg_match('/^[a-f0-9]{6}$/', $roomId) || !file_exists($file)) {
    fail('Room not found');
}

$fp = fopen($file, 'c+');
if (!$fp || !flock($fp, LOCK_EX)) {
    fail('Could not lock room file. Try again.');
}

$raw = stream_get_contents($fp);
$room = json_decode($raw, true);
if (!is_array($room)) {
    flock($fp, LOCK_UN);
    fclose($fp);
    fail('Room data is corrupted.');
}
foreach (['members', 'checklist', 'expenses', 'payments'] as $k) {
    if (!isset($room[$k]) || !is_array($room[$k])) {
        $room[$k] = [];
    }
}

$error = null;
$categories = ['Essentials', 'Food', 'Drinks', 'Gear', 'Other'];

switch ($action) {
    case 'rename_room':
        $title = clean(post('title'), 60);
        if ($title === '') {
            $error = 'Enter a room name.';
        } else {
            $room['title'] = $title;
        }
        break;

    case 'add_member':
        $m = clean(post('member'), 30);
        $exists = in_array(mb_strtolower($m), array_map('mb_strtolower', $room['members']), true);
        if ($m === '') {
            $error = 'Enter a member name.';
        } elseif (mb_strtolower($m) === 'anyone') {
            $error = '"Anyone" is a reserved name. Please use a different name.';
        } elseif ($exists) {
            $error = 'That member already exists.';
        } elseif (count($room['members']) >= MAX_MEMBERS) {
            $error = 'Member limit reached (' . MAX_MEMBERS . ').';
        } else {
            $room['members'][] = $m;
        }
        break;

    case 'remove_member':
        $m = clean(post('member'), 30);
        $used = false;
        foreach ($room['expenses'] as $e) {
            if (($e['paid_by'] ?? '') === $m || in_array($m, $e['split_between'] ?? [], true)) {
                $used = true;
            }
        }
        foreach ($room['payments'] as $p) {
            if (($p['from'] ?? '') === $m || ($p['to'] ?? '') === $m) {
                $used = true;
            }
        }
        if (!in_array($m, $room['members'], true)) {
            $error = 'Member not found.';
        } elseif (count($room['members']) <= 1) {
            $error = 'A room needs at least one member.';
        } elseif ($used) {
            $error = "$m is part of an expense or payment, so they can't be removed. Delete those first.";
        } else {
            $room['members'] = array_values(array_diff($room['members'], [$m]));
            foreach ($room['checklist'] as $i => $item) {
                if (($item['assignee'] ?? '') === $m) {
                    $room['checklist'][$i]['assignee'] = 'Anyone';
                }
            }
        }
        break;

    case 'add_item':
        $text = clean(post('text'), 100);
        $qty = min(999, max(1, intval(post('qty') ?: 1)));
        $category = in_array(post('category'), $categories, true) ? post('category') : 'Essentials';
        $assignee = clean(post('assignee') ?: 'Anyone', 30);
        if ($assignee !== 'Anyone' && !in_array($assignee, $room['members'], true)) {
            $assignee = 'Anyone';
        }
        if ($text === '') {
            $error = 'Enter an item name.';
        } elseif (count($room['checklist']) >= MAX_ITEMS) {
            $error = 'Checklist limit reached (' . MAX_ITEMS . ' items).';
        } else {
            $room['checklist'][] = [
                'id' => uniqid('item_'),
                'text' => $text,
                'qty' => $qty,
                'category' => $category,
                'assignee' => $assignee,
                'checked' => false,
            ];
        }
        break;

    case 'edit_item':
        $itemId = post('item_id');
        $text = clean(post('text'), 100);
        $qty = min(999, max(1, intval(post('qty') ?: 1)));
        if ($text === '') {
            $error = 'Item name cannot be empty.';
            break;
        }
        foreach ($room['checklist'] as $i => $item) {
            if ($item['id'] === $itemId) {
                $room['checklist'][$i]['text'] = $text;
                $room['checklist'][$i]['qty'] = $qty;
                break;
            }
        }
        break;

    case 'toggle_item':
        $itemId = post('item_id');
        foreach ($room['checklist'] as $i => $item) {
            if ($item['id'] === $itemId) {
                $room['checklist'][$i]['checked'] = !$item['checked'];
                break;
            }
        }
        break;

    case 'delete_item':
        $itemId = post('item_id');
        $room['checklist'] = array_values(array_filter($room['checklist'], fn($i) => $i['id'] !== $itemId));
        break;

    case 'clear_checked':
        $room['checklist'] = array_values(array_filter($room['checklist'], fn($i) => empty($i['checked'])));
        break;

    case 'add_expense':
        $title = clean(post('title'), 100);
        $amount = money(post('amount'));
        $paidBy = clean(post('paid_by'), 30);
        $split = json_decode(post('split_between') ?: '[]', true);
        $split = is_array($split) ? array_values(array_intersect($room['members'], $split)) : [];
        $linkedId = post('item_id');
        $linkedText = '';
        foreach ($room['checklist'] as $i => $item) {
            if ($linkedId !== '' && $item['id'] === $linkedId) {
                $linkedText = $item['text'];
                $room['checklist'][$i]['checked'] = true; // bought it, so tick it off
                break;
            }
        }

        if ($title === '' || $amount <= 0) {
            $error = 'Enter a valid title and an amount up to ₱' . number_format(MAX_AMOUNT) . '.';
        } elseif (!in_array($paidBy, $room['members'], true)) {
            $error = 'Payer is not a member of this room.';
        } elseif (empty($split)) {
            $error = 'Select at least one person to split with.';
        } elseif (count($room['expenses']) >= MAX_EXPENSES) {
            $error = 'Expense limit reached (' . MAX_EXPENSES . ').';
        } else {
            $room['expenses'][] = [
                'id' => uniqid('exp_'),
                'title' => $title,
                'amount' => $amount,
                'paid_by' => $paidBy,
                'split_between' => $split,
                'item_id' => $linkedText !== '' ? $linkedId : '',
                'item' => $linkedText,
            ];
        }
        break;

    case 'edit_expense':
        $expId = post('expense_id');
        $title = clean(post('title'), 100);
        $amount = money(post('amount'));
        if ($title === '' || $amount <= 0) {
            $error = 'Enter a valid title and an amount up to ₱' . number_format(MAX_AMOUNT) . '.';
            break;
        }
        foreach ($room['expenses'] as $i => $exp) {
            if ($exp['id'] === $expId) {
                if (round((float)$exp['amount'], 2) !== $amount) {
                    $room['payments'] = [];
                }
                $room['expenses'][$i]['title'] = $title;
                $room['expenses'][$i]['amount'] = $amount;
                break;
            }
        }
        break;

    case 'delete_expense':
        $expId = post('expense_id');
        $room['expenses'] = array_values(array_filter($room['expenses'], fn($e) => $e['id'] !== $expId));
        $room['payments'] = [];
        break;

    case 'record_payment':
        $from = clean(post('from'), 30);
        $to = clean(post('to'), 30);
        $amount = money(post('amount'));
        if (
            $amount <= 0 || $from === $to ||
            !in_array($from, $room['members'], true) || !in_array($to, $room['members'], true)
        ) {
            $error = 'Invalid payment.';
        } elseif (count($room['payments']) >= MAX_PAYMENTS) {
            $error = 'Payment limit reached (' . MAX_PAYMENTS . ').';
        } else {
            $room['payments'][] = [
                'id' => uniqid('pay_'),
                'from' => $from,
                'to' => $to,
                'amount' => $amount,
            ];
        }
        break;

    case 'clear_payments':
        $room['payments'] = [];
        break;

    case 'delete_payment':
        $payId = post('payment_id');
        $room['payments'] = array_values(array_filter($room['payments'], fn($p) => $p['id'] !== $payId));
        break;

    default:
        $error = 'Unknown action.';
}

if ($error === null) {
    $json = json_encode($room, JSON_UNESCAPED_UNICODE);
    if ($json === false) {
        $error = 'Could not save that change.';
    } else {
        ftruncate($fp, 0);
        rewind($fp);
        $written = fwrite($fp, $json);
        if ($written !== strlen($json)) {
            // disk full or similar: put the old data back so the room is never lost
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, $raw);
            $error = 'Could not save (the server may be out of space).';
        }
        fflush($fp);
    }
}
flock($fp, LOCK_UN);
fclose($fp);

if ($error !== null) {
    fail($error);
}
respond($room);
