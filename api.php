<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

const NODE_API_BASE = 'http://127.0.0.1:3000';

$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

$routes = [
    'status' => ['method' => 'GET', 'path' => '/api/status'],
    'control' => ['method' => 'POST', 'path' => '/api/control'],
    'simulate' => ['method' => 'POST', 'path' => '/api/simulate'],
    'clear_logs' => ['method' => 'POST', 'path' => '/api/logs/clear'],
];

if (!isset($routes[$action])) {
    http_response_code(400);
    echo json_encode([
        'ok' => false,
        'error' => 'Parameter action tidak valid. Gunakan: status, control, simulate, atau clear_logs.'
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$route = $routes[$action];
if ($method !== $route['method']) {
    http_response_code(405);
    echo json_encode([
        'ok' => false,
        'error' => "Metode HTTP harus {$route['method']} untuk action={$action}."
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$rawBody = '';
if ($route['method'] === 'POST') {
    $rawBody = file_get_contents('php://input');
    if ($rawBody === false || trim($rawBody) === '') {
        $rawBody = '{}';
    }
}

$headers = [
    'Accept: application/json',
    'Connection: close',
];
if ($route['method'] === 'POST') {
    $headers[] = 'Content-Type: application/json; charset=utf-8';
    $headers[] = 'Content-Length: ' . strlen($rawBody);
}

$context = stream_context_create([
    'http' => [
        'method' => $route['method'],
        'header' => implode("\r\n", $headers) . "\r\n",
        'content' => $route['method'] === 'POST' ? $rawBody : '',
        'timeout' => 2.0,
        'ignore_errors' => true,
    ],
]);

$url = NODE_API_BASE . $route['path'];
$response = @file_get_contents($url, false, $context);

if ($response === false) {
    http_response_code(503);
    echo json_encode([
        'ok' => false,
        'error' => 'Backend Node.js (port 3000) tidak merespons. Pastikan server.js sedang berjalan.'
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$statusCode = 200;
if (isset($http_response_header) && is_array($http_response_header) && isset($http_response_header[0])) {
    if (preg_match('/HTTP\/\S+\s+(\d{3})/', $http_response_header[0], $matches)) {
        $statusCode = (int)$matches[1];
    }
}

http_response_code($statusCode);
echo $response;
