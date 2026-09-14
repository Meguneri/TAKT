"""Bounded provider I/O shared by background notification producers."""
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore, Lock


class PushDeliveryPool:
    def __init__(self, workers=8, capacity=32):
        self.workers = workers
        self.slots = BoundedSemaphore(capacity)
        self.lock = Lock()
        self.executor = None

    def submit(self, operation, *args):
        # Backpressure affects only background producers, never HTTP handlers.
        self.slots.acquire()
        try:
            with self.lock:
                # Lazy creation keeps worker threads out of Gunicorn's preload.
                if self.executor is None:
                    self.executor = ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix="takt-push-io")
                future = self.executor.submit(operation, *args)
        except BaseException:
            self.slots.release()
            raise
        future.add_done_callback(lambda _: self.slots.release())
        return future


push_delivery_pool = PushDeliveryPool()
